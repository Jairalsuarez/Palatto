begin;

create function public.order_has_pickup(p_takeaway boolean, p_items jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p_takeaway, false) or exists (
    select 1 from jsonb_array_elements(p_items) i where coalesce((i->>'takeaway_quantity')::integer, 0) > 0
  );
$$;

create function public.finish_paid_table_order() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not old.paid and new.paid and old.status = 'en_proceso'
     and (new.delivered_at is null or not public.order_has_pickup(new.takeaway, new.items)) then
    -- Split collection used to mark preparation finished when it closed the bill.
    new.status := old.status;
    new.delivered_at := null;
    if not public.order_has_pickup(new.takeaway, new.items) and new.ready_at is null then
      new.status := 'completado';
    end if;
  end if;
  if new.paid and new.status = 'completado' and new.delivered_at is null
     and not public.order_has_pickup(new.takeaway, new.items) then
    new.delivered_at := clock_timestamp();
  end if;
  return new;
end $$;
create trigger finish_paid_table_order before update of paid, status on public.orders
for each row execute function public.finish_paid_table_order();

select cron.schedule('palatto-auto-ready-orders', '5 seconds', $job$
  do $tick$
  begin
    if not pg_try_advisory_xact_lock(81003) then return; end if;
    update public.orders o
    set status = 'completado', auto_ready_at = now(), version = version + 1
    where o.status = 'en_proceso' and o.delivered_at is null
      and o.accepted_at is not null and o.prep_paused_at is null and o.ready_at <= now()
      and not public.order_has_pickup(o.takeaway, o.items);
  end $tick$;
$job$);

create or replace function public.kitchen_advance_order(p_id uuid,p_version integer) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  if public.current_app_role() is distinct from 'cocinero' then raise exception 'Solo cocina puede finalizar pedidos.'; end if;
  perform pg_advisory_xact_lock(81003);
  select * into o from public.orders where id=p_id for update;
  if not found or o.version is distinct from p_version then raise exception 'El pedido cambió. Actualiza e inténtalo de nuevo.'; end if;
  if (o.accepted_at is null and not public.order_has_pickup(o.takeaway, o.items))
    or (o.status <> 'en_proceso' and not (o.auto_ready_at is not null and public.order_has_pickup(o.takeaway, o.items)))
    or o.delivered_at is not null or o.prep_paused_at is not null then
    raise exception 'Este pedido no está en preparación.';
  end if;
  update public.orders set status='completado', ready_at=now(), auto_ready_at=null, version=version+1 where id=p_id;
  insert into public.audits(order_id,actor,reason,before_data,after_data)
  values(p_id,auth.uid(),'Preparación finalizada',to_jsonb(o),jsonb_build_object('status','completado','ready_at',now()));
end $$;

create function public.extend_kitchen_queue(p_id uuid, p_version integer, p_minutes integer) returns setof public.orders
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
    where (o.created_at, o.order_day, o.number, o.id) >= (target.created_at, target.order_day, target.number, target.id)
      and o.delivered_at is null and o.accepted_at is not null and o.ready_at is not null
      and (o.id = target.id or o.status = 'en_proceso' or o.auto_ready_at is not null)
    order by o.created_at, o.order_day, o.number, o.id for update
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
revoke all on function public.extend_kitchen_queue(uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.extend_kitchen_queue(uuid,integer,integer) to authenticated;

create or replace function public.read_pickup_tracking(p_token uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'code', case when o.security_code_enabled then o.security_code end, 'readyRemindedAt', l.ready_reminded_at,
    'status', case when o.delivered_at is not null and public.order_has_pickup(o.takeaway,o.items) then 'delivered'
      when o.status = 'completado' and not (o.auto_ready_at is not null and public.order_has_pickup(o.takeaway,o.items)) then 'ready'
      else 'preparing' end,
    'readyAt', o.ready_at, 'pausedAt', o.prep_paused_at, 'paid', o.paid, 'takeaway', o.takeaway,
    'requiresKitchenConfirmation', public.order_has_pickup(o.takeaway,o.items),
    'expiresAt', case when o.delivered_at is null then l.expires_at else least(l.expires_at,o.delivered_at + interval '10 minutes') end,
    'amountDue', case when o.paid then 0 else greatest(0,
      coalesce((select sum((i->>'price')::integer * (i->>'quantity')::integer +
        coalesce((i->>'takeaway_fee')::integer, 0) * coalesce((i->>'takeaway_quantity')::integer, 0))
        from jsonb_array_elements(o.items) i), 0) + coalesce(o.adjustment, 0) -
      coalesce((select sum(p.amount) from public.order_payments p where p.order_id = o.id), 0)) end,
    'items', (select jsonb_agg(jsonb_build_object('name', i->>'name', 'quantity', i->'quantity'))
      from jsonb_array_elements(o.items) i)
  )
  from public.pickup_tracking_links l join public.orders o on o.id = l.order_id
  where l.token = p_token and l.expires_at > now()
    and (o.delivered_at is null or o.delivered_at + interval '10 minutes' > now())
$$;
notify pgrst,'reload schema';
commit;
