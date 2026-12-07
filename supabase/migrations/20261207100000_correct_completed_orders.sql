begin;

create function public.correct_completed_order(
  p_id uuid, p_version integer, p_customer text, p_notes text, p_items jsonb,
  p_reason text, p_total integer, p_method public.payment_method default null,
  p_receipt text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  original public.orders;
  resolved jsonb;
  old_total integer;
  new_subtotal integer;
  difference integer;
  all_takeaway boolean;
  movement_id uuid;
begin
  if not public.can_manage_cash('palatto') then raise exception 'No tienes permiso para corregir pedidos cobrados.'; end if;
  if length(trim(coalesce(p_reason,''))) not between 3 and 300 then raise exception 'Indica el motivo de la corrección.'; end if;
  if length(trim(coalesce(p_customer,''))) not between 1 and 120 then raise exception 'Indica el nombre del cliente.'; end if;
  if p_total is null or p_total not between 0 and 100000000 then raise exception 'El total corregido no es válido.'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'Indica los productos del pedido.'; end if;

  perform pg_advisory_xact_lock(81001);
  select * into original from public.orders where id=p_id for update;
  if not found or original.version is distinct from p_version then raise exception 'El pedido cambió. Actualiza e inténtalo de nuevo.'; end if;
  if not original.paid or (original.status <> 'completado' and original.delivered_at is null) then
    raise exception 'Esta corrección solo está disponible para pedidos completados y cobrados.';
  end if;
  resolved := public.resolve_items(p_items, original.items, false);
  select greatest(0,coalesce(sum((i->>'price')::integer*(i->>'quantity')::integer
    +coalesce((i->>'takeaway_fee')::integer,0)*coalesce((i->>'takeaway_quantity')::integer,0)),0)+coalesce(original.adjustment,0))
    into old_total from jsonb_array_elements(original.items) i;
  select coalesce(sum((i->>'price')::integer*(i->>'quantity')::integer
    +coalesce((i->>'takeaway_fee')::integer,0)*coalesce((i->>'takeaway_quantity')::integer,0)),0),
    coalesce(bool_and(coalesce((i->>'takeaway_quantity')::integer,0)=(i->>'quantity')::integer),false)
    into new_subtotal,all_takeaway from jsonb_array_elements(resolved) i;
  difference := p_total-old_total;

  if difference <> 0 then
    if p_method is null then raise exception 'Confirma el medio de pago o devolución de la diferencia.'; end if;
    if (difference > 0 and p_method='transferencia') or p_receipt is not null then
      perform public.check_receipt(p_receipt);
    end if;
    if difference < 0 and coalesce((select sum(amount) from public.movements where business='palatto' and method=p_method),0) < -difference then
      raise exception 'El saldo disponible de ese medio no cubre la devolución.';
    end if;
    insert into public.movements(business,amount,method,reason,order_id,actor,kind,receipt)
      values('palatto',difference,p_method,'Corrección de importe #'||original.number,p_id,auth.uid(),'correccion',p_receipt)
      returning id into movement_id;
  end if;

  update public.orders set customer=trim(p_customer), notes=left(coalesce(p_notes,''),2000), items=resolved,
    takeaway=all_takeaway, adjustment=p_total-new_subtotal, adjustment_reason=trim(p_reason),version=version+1 where id=p_id;
  insert into public.audits(order_id,actor,reason,before_data,after_data)
    values(p_id,auth.uid(),'Corrección: '||trim(p_reason),to_jsonb(original),jsonb_build_object(
      'customer',trim(p_customer),'notes',left(coalesce(p_notes,''),2000),'items',resolved,'takeaway',all_takeaway,
      'previous_total',old_total,'total',p_total,'delta',difference,'method',case when difference<>0 then p_method end,'movement_id',movement_id));
end $$;

revoke all on function public.correct_completed_order(uuid,integer,text,text,jsonb,text,integer,public.payment_method,text) from public,anon,authenticated;
grant execute on function public.correct_completed_order(uuid,integer,text,text,jsonb,text,integer,public.payment_method,text) to authenticated;
notify pgrst,'reload schema';
commit;
