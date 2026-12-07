begin;

create function public.correct_order_payment_method(
  p_id uuid, p_version integer, p_method public.payment_method, p_receipt text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  original public.orders;
  other_method public.payment_method;
  order_total bigint;
  booked_total bigint := 0;
  actual_other bigint := 0;
  entries jsonb := '[]'::jsonb;
  account record;
begin
  if not public.can_manage_cash('palatto') then
    raise exception 'No tienes permiso para corregir el medio de pago.';
  end if;
  if p_method is null then raise exception 'Elige un medio de pago.'; end if;
  other_method := case when p_method = 'efectivo' then 'transferencia' else 'efectivo' end;
  perform pg_advisory_xact_lock(81001);
  select * into original from public.orders where id = p_id for update;
  if not found or original.version is distinct from p_version then
    raise exception 'El pedido cambió. Actualiza e inténtalo de nuevo.';
  end if;
  if not original.paid then raise exception 'El pedido todavía no está cobrado.'; end if;

  select greatest(0, sum((i->>'price')::integer * (i->>'quantity')::integer
    + coalesce((i->>'takeaway_fee')::integer, 0) * coalesce((i->>'takeaway_quantity')::integer, 0))
    + coalesce(original.adjustment, 0))
  into order_total from jsonb_array_elements(original.items) i;

  for account in
    select business,
      business = 'carreta' and reason like 'Seguimiento de Colas · %' as tracking,
      sum(amount) as balance,
      coalesce(sum(amount) filter (where method = other_method), 0) as other_amount
    from public.movements
    where order_id = p_id and (
      kind = 'cobro' or (kind = 'correccion' and reason like any (array[
        'Corrección de importe #%', 'Corrección de medio #%', 'Corrección #%',
        'Reclasificación de bebida del pedido #%', 'Seguimiento de Colas · Corrección de medio #%'
      ]))
    )
    group by 1, 2
  loop
    if not account.tracking then
      booked_total := booked_total + account.balance;
      actual_other := actual_other + account.other_amount;
    end if;
    if account.other_amount <> 0 then
      entries := entries || jsonb_build_array(jsonb_build_object(
        'business', account.business, 'tracking', account.tracking, 'amount', account.other_amount));
    end if;
  end loop;

  if booked_total <> order_total then
    raise exception 'Los cobros registrados no coinciden con el total del pedido. Revisa sus movimientos antes de cambiar el medio de pago.';
  end if;
  if actual_other = 0 then
    raise exception 'El pedido ya está registrado en ese medio de pago.';
  end if;
  if p_method = 'transferencia' then perform public.check_receipt(p_receipt); end if;

  insert into public.movements(business, amount, method, reason, order_id, actor, kind, receipt)
  select entry.business, leg.amount, leg.method,
    case when entry.tracking then 'Seguimiento de Colas · ' else '' end
      || 'Corrección de medio #' || original.number,
    p_id, auth.uid(), 'correccion', case when leg.method = p_method and p_method = 'transferencia' then p_receipt end
  from jsonb_to_recordset(entries) as entry(business public.business, tracking boolean, amount integer)
  cross join lateral (values (p_method, entry.amount), (other_method, -entry.amount)) leg(method, amount);

  update public.orders set method = p_method, mixed_payment = false,
    receipt = case when p_method = 'transferencia' then p_receipt end, version = version + 1
  where id = p_id;
  insert into public.audits(order_id, actor, reason, before_data, after_data)
  values (p_id, auth.uid(), 'Medio de pago corregido a ' || p_method, to_jsonb(original),
    jsonb_build_object('method', p_method, 'total', order_total, 'amount_reclassified', actual_other,
      'receipt', case when p_method = 'transferencia' then p_receipt end, 'entries', entries));
end $$;

revoke all on function public.correct_order_payment_method(uuid,integer,public.payment_method,text) from public,anon,authenticated;
grant execute on function public.correct_order_payment_method(uuid,integer,public.payment_method,text) to authenticated;
notify pgrst,'reload schema';
commit;
