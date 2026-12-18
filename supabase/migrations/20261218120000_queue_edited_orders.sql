begin;

create or replace function public.correct_completed_order(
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
  reopened boolean;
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
  reopened := original.reopened_at is not null and original.status = 'en_proceso' and original.delivered_at is null;
  if not original.paid or (original.status <> 'completado' and original.delivered_at is null and not reopened
    and not coalesce(original.prep_paused_at is null and original.ready_at <= clock_timestamp(), false)) then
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
  if reopened and difference <> 0 then
    raise exception 'El importe cobrado se conserva mientras el pedido reabierto está en proceso.';
  end if;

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

create function public.save_order_edit(p_id uuid, p_version integer, p_customer text, p_notes text,
  p_items jsonb, p_takeaway boolean, p_prep_minutes integer default null, p_total integer default null,
  p_reason text default null, p_method public.payment_method default null, p_receipt text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  original public.orders;
  edited public.orders;
  queued_at timestamptz;
  starts_at timestamptz;
  finishes_at timestamptz;
  estimated_minutes integer;
  minutes integer;
begin
  perform public.require_writer();
  if p_prep_minutes is not null and p_prep_minutes not between 1 and 240 then
    raise exception 'Indica entre 1 y 240 minutos de preparación.';
  end if;
  -- Match the lock order for creating orders and changing kitchen times.
  perform pg_advisory_xact_lock(81001);
  perform pg_advisory_xact_lock(81003);
  select * into original from public.orders where id = p_id for update;
  if not found or original.version is distinct from p_version then
    raise exception 'El pedido cambió. Actualiza e inténtalo de nuevo.';
  end if;
  if original.paid then
    perform public.correct_completed_order(p_id, p_version, p_customer, p_notes, p_items, p_reason, p_total, p_method, p_receipt);
  else
    perform public.edit_order(p_id, p_version, p_customer, p_notes, p_items, p_takeaway);
  end if;

  select * into strict edited from public.orders where id = p_id;
  queued_at := clock_timestamp();
  if original.prep_paused_at is not null or (
    original.delivered_at is null and original.status <> 'completado' and original.ready_at > queued_at
  ) then
    return to_jsonb(edited);
  end if;

  -- Only the net increase for each kitchen product needs to be prepared.
  with previous as (
    select item->>'product_id' as product_id, sum((item->>'quantity')::integer)::integer as quantity
    from jsonb_array_elements(original.items) item
    group by 1
  ), additions as (
    select i->>'name' as name, greatest(0, (i->>'quantity')::integer - coalesce(previous.quantity, 0)) as quantity,
      coalesce(p.prep_minutes, 10) as prep_minutes
    from jsonb_array_elements(edited.items) i
    left join previous on previous.product_id = i->>'product_id'
    left join public.products p on p.id = (i->>'product_id')::uuid
    where not (coalesce((i->>'is_drink')::boolean, false) or i->>'business' = 'carreta')
  )
  select least(240, max(greatest(prep_minutes, case when name ~* '\malitas?\M' then 15 else 10 end)
    + 3 * (quantity - 1)) + 5 * (count(*) - 1))
  into estimated_minutes from additions where quantity > 0
  having count(*) > 0;
  if estimated_minutes is null then return to_jsonb(edited); end if;
  minutes := coalesce(p_prep_minutes, estimated_minutes);

  select greatest(queued_at, coalesce(max(o.ready_at + coalesce(
    greatest(queued_at - o.prep_paused_at, interval '0 seconds'), interval '0 seconds'
  )), queued_at))
  into starts_at
  from public.orders o
  where o.id <> p_id and o.status = 'en_proceso' and o.delivered_at is null
    and o.ready_at is not null
    and exists (select 1 from jsonb_array_elements(o.items) i
      where not (coalesce((i->>'is_drink')::boolean, false) or i->>'business' = 'carreta'));
  finishes_at := starts_at + make_interval(mins => minutes);

  update public.orders set status = 'en_proceso', delivered_at = null, reopened_at = queued_at,
    accepted_at = starts_at, ready_at = finishes_at, prep_minutes = minutes,
    auto_ready_at = null, prep_requested = false
  where id = p_id returning * into edited;
  insert into public.audits(order_id, actor, reason, before_data, after_data)
  values (p_id, auth.uid(), 'Pedido devuelto a la cola por productos agregados', to_jsonb(original),
    jsonb_build_object('status', edited.status, 'accepted_at', starts_at, 'ready_at', finishes_at, 'prep_minutes', minutes));
  return to_jsonb(edited);
end $$;

revoke all on function public.save_order_edit(uuid,integer,text,text,jsonb,boolean,integer,integer,text,public.payment_method,text) from public,anon,authenticated;
grant execute on function public.save_order_edit(uuid,integer,text,text,jsonb,boolean,integer,integer,text,public.payment_method,text) to authenticated;

create or replace function public.extend_kitchen_queue(p_id uuid, p_version integer, p_minutes integer) returns setof public.orders
language plpgsql security definer set search_path = '' as $$
declare
  target public.orders;
  changed public.orders;
  previous public.orders;
  at_time timestamptz;
begin
  if not coalesce(public.current_app_role() in ('superadmin','administrador','cocinero'), false) then
    raise exception 'No tienes permiso para aumentar el tiempo.';
  end if;
  if p_minutes is null or p_minutes not between 1 and 120 then raise exception 'Indica entre 1 y 120 minutos adicionales.'; end if;
  perform pg_advisory_xact_lock(81003);
  select * into target from public.orders where id = p_id for update;
  if not found or target.version is distinct from p_version then raise exception 'El pedido cambió. Actualiza e inténtalo de nuevo.'; end if;
  if target.delivered_at is not null or target.accepted_at is null or target.ready_at is null
     or target.prep_paused_at is not null then
    raise exception 'Este pedido ya no admite cambios de tiempo.';
  end if;
  at_time := clock_timestamp();
  for previous in
    select o.* from public.orders o
    where (coalesce(o.reopened_at, o.created_at), o.order_day, o.number, o.id)
      >= (coalesce(target.reopened_at, target.created_at), target.order_day, target.number, target.id)
      and o.delivered_at is null and o.accepted_at is not null and o.ready_at is not null
      and (o.id = target.id or o.status = 'en_proceso' or o.auto_ready_at is not null)
    order by coalesce(o.reopened_at, o.created_at), o.order_day, o.number, o.id for update
  loop
    update public.orders o
    set ready_at = greatest(o.ready_at, coalesce(o.prep_paused_at, at_time)) + make_interval(mins => p_minutes),
      status = 'en_proceso', auto_ready_at = null, version = o.version + 1
    where o.id = previous.id
    returning o.* into changed;
    insert into public.audits(order_id,actor,reason,before_data,after_data)
    values(changed.id,auth.uid(),'Tiempo de preparación aumentado · +' || p_minutes || ' min',
      to_jsonb(previous),jsonb_build_object('ready_at',changed.ready_at,'status',changed.status,'minutes_added',p_minutes,'source_order_id',p_id));
    return next changed;
  end loop;
end $$;

notify pgrst,'reload schema';
commit;
