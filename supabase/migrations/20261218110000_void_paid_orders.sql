begin;

alter table public.deleted_orders add column payment_history jsonb;
alter table public.movements add column deleted_order_id uuid references public.deleted_orders(id);

create or replace function public.delete_order(p_id uuid, p_version integer, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  original public.orders;
  archive_id uuid;
  order_amount integer;
begin
  perform public.require_writer();
  if length(trim(coalesce(p_reason, ''))) not between 3 and 300 then
    raise exception 'Escribe un motivo válido para eliminar el pedido.';
  end if;

  perform pg_advisory_xact_lock(81001);
  select * into original from public.orders where id = p_id for update;
  if not found or original.version is distinct from p_version then
    raise exception 'El pedido cambió. Actualiza e inténtalo de nuevo.';
  end if;
  if original.paid and not coalesce(public.can_manage_cash('palatto'), false) then
    raise exception 'No tienes permiso para eliminar un pedido cobrado.';
  end if;
  if not original.paid and exists (select 1 from public.order_payments where order_id = p_id) then
    raise exception 'El pedido tiene pagos divididos pendientes y no puede eliminarse.';
  end if;
  if not original.paid and exists (select 1 from public.movements where order_id = p_id) then
    raise exception 'El pedido tiene cobros registrados y no puede eliminarse.';
  end if;

  select greatest(0, coalesce(sum(
    (i->>'price')::integer * (i->>'quantity')::integer
    + coalesce((i->>'takeaway_fee')::integer, 0) * coalesce((i->>'takeaway_quantity')::integer, 0)
  ), 0) + coalesce(original.adjustment, 0))
  into order_amount from jsonb_array_elements(original.items) i;
  if original.paid and order_amount > 0 and not exists (
    select 1 from public.movements
    where order_id = p_id and kind = 'cobro'
      and not (business = 'carreta' and reason like 'Seguimiento de Colas · %')
  ) then
    raise exception 'No se encontraron los cobros del pedido. Revisa sus movimientos de Caja.';
  end if;

  insert into public.deleted_orders(order_id, order_number, customer, items, total, reason, deleted_by, payment_history)
  values (p_id, original.number, original.customer, original.items, order_amount, trim(p_reason), auth.uid(),
    case when original.paid then jsonb_build_object(
      'order', to_jsonb(original),
      'payments', (select coalesce(jsonb_agg(to_jsonb(p) order by p.created_at, p.id), '[]') from public.order_payments p where p.order_id = p_id),
      'audits', (select coalesce(jsonb_agg(to_jsonb(a) order by a.created_at, a.id), '[]') from public.audits a where a.order_id = p_id)
    ) end)
  returning id into archive_id;

  if original.paid then
    insert into public.movements(business, amount, method, reason, deleted_order_id, actor, kind)
    select account.business, -account.balance, account.method,
      case when account.tracking then 'Seguimiento de Colas · ' else '' end
        || 'Anulación de cobro #' || original.number || ' · ' || trim(p_reason),
      archive_id, auth.uid(), 'correccion'
    from (
      select business, method,
        business = 'carreta' and reason like 'Seguimiento de Colas · %' as tracking,
        sum(amount) as balance
      from public.movements
      where order_id = p_id
      group by 1, 2, 3
    ) account
    where account.balance <> 0;

    update public.movements set order_id = null, deleted_order_id = archive_id where order_id = p_id;
  end if;

  delete from public.audits where order_id = p_id;
  delete from public.orders where id = p_id;
end $$;

notify pgrst, 'reload schema';
commit;
