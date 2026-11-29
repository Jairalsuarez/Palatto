begin;
alter table public.orders add column prep_paused_at timestamptz;

create function public.pause_pickup_preparation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.orders set prep_paused_at = clock_timestamp(), version = version + 1
  where id=new.order_id and status='en_proceso' and ready_at is not null and prep_paused_at is null;
  return new;
end $$;
revoke all on function public.pause_pickup_preparation() from public, anon, authenticated;
create trigger pause_pickup_preparation after insert on public.pickup_additions
for each row when (new.status = 'pending') execute function public.pause_pickup_preparation();

create function public.guard_paused_pickup() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.prep_paused_at is not null and new.prep_paused_at is not null
     and ((not old.paid and new.paid) or (old.status <> new.status and new.status = 'completado')) then
    raise exception 'Responde primero la solicitud de cambio del cliente.';
  end if;
  return new;
end $$;
create trigger guard_paused_pickup before update on public.orders
for each row execute function public.guard_paused_pickup();

create function public.guard_paused_pickup_payment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare paused_at timestamptz;
begin
  select prep_paused_at into paused_at from public.orders where id=new.order_id for update;
  if paused_at is not null then
    raise exception 'Responde primero la solicitud de cambio del cliente.';
  end if;
  return new;
end $$;
revoke all on function public.guard_paused_pickup_payment() from public, anon, authenticated;
create trigger guard_paused_pickup_payment before insert on public.order_payments
for each row execute function public.guard_paused_pickup_payment();

update public.orders o set prep_paused_at = clock_timestamp(), version = version + 1
where o.status = 'en_proceso' and o.ready_at is not null and not o.paid and o.delivered_at is null
  and not exists (select 1 from public.order_payments p where p.order_id=o.id)
  and exists (select 1 from public.pickup_additions r where r.order_id=o.id and r.status='pending');

select cron.schedule('palatto-auto-ready-orders', '5 seconds', $job$
  update public.orders
  set status = 'completado', auto_ready_at = now(), version = version + 1
  where status = 'en_proceso' and delivered_at is null
    and accepted_at is not null and prep_paused_at is null and ready_at <= now()
$job$);
create or replace function public.read_pickup_tracking(p_token uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'number', o.number, 'code', o.security_code,
    'status', case when o.delivered_at is not null then 'delivered' when o.status = 'completado' then 'ready' else 'preparing' end,
    'readyAt', o.ready_at, 'pausedAt', o.prep_paused_at, 'paid', o.paid, 'takeaway', o.takeaway,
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
  where l.token = p_token and l.expires_at > now() and o.security_code_enabled
    and (o.delivered_at is null or o.delivered_at + interval '10 minutes' > now())
$$;
create or replace function public.resolve_pickup_addition(p_request uuid, p_accept boolean, p_extra_minutes integer) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.pickup_additions; o public.orders; requested jsonb; resolved jsonb; next_ready timestamptz; all_takeaway boolean;
begin
  if public.current_app_role() is distinct from 'cocinero' then raise exception 'Solo cocina puede responder.'; end if;
  if p_accept is null or p_extra_minutes is null or p_extra_minutes not between 0 and 120 then raise exception 'Tiempo adicional inválido.'; end if;
  perform pg_advisory_xact_lock(81001);
  select orders.* into o from public.orders join public.pickup_additions a on a.order_id=orders.id where a.id=p_request for update of orders;
  if not found then raise exception 'El pedido ya no está disponible.'; end if;
  select * into r from public.pickup_additions where id=p_request and status='pending' for update;
  if not found then raise exception 'La solicitud ya fue respondida.'; end if;
  if not p_accept then
    update public.orders set ready_at=case when prep_paused_at is null then ready_at
      else ready_at + (clock_timestamp() - prep_paused_at) end, prep_paused_at=null,
      version=version+1 where id=o.id and prep_paused_at is not null;
    update public.pickup_additions set status='rejected' where id=r.id;
    return;
  end if;
  if o.paid or o.delivered_at is not null or exists(select 1 from public.order_payments where order_id=o.id) then
    raise exception 'El pedido ya tiene un pago o fue entregado.';
  end if;

  select jsonb_agg(case when i->>'product_id'=r.product_id::text then
    i || jsonb_build_object('quantity',(i->>'quantity')::integer+r.quantity,
      'takeaway_quantity',coalesce((i->>'takeaway_quantity')::integer,0)+r.quantity)
    else i end)
  into requested from jsonb_array_elements(o.items) i;
  if r.product_id is not null and not exists(select 1 from jsonb_array_elements(o.items) i where i->>'product_id'=r.product_id::text) then
    requested := requested || jsonb_build_array(jsonb_build_object('product_id',r.product_id,'quantity',r.quantity,'takeaway_quantity',r.quantity));
  end if;
  if r.takeaway is not null then
    select jsonb_agg(i || jsonb_build_object('takeaway_quantity',case when r.takeaway then (i->>'quantity')::integer else 0 end))
      into requested from jsonb_array_elements(requested) i;
  end if;
  resolved := public.resolve_items(requested,o.items,o.takeaway);
  select bool_and((i->>'takeaway_quantity')::integer=(i->>'quantity')::integer)
    into all_takeaway from jsonb_array_elements(resolved) i;
  if o.prep_paused_at is not null then
    o.ready_at := o.ready_at + (clock_timestamp() - o.prep_paused_at);
  end if;
  next_ready := case when p_extra_minutes > 0 then greatest(now(),o.ready_at)+make_interval(mins=>p_extra_minutes) else o.ready_at end;
  update public.orders set items=resolved, takeaway=all_takeaway,
    status=case when p_extra_minutes>0 then 'en_proceso' else o.status end,
    accepted_at=case when p_extra_minutes>0 then coalesce(o.accepted_at,now()) else o.accepted_at end,
    ready_at=next_ready, prep_paused_at=null,
    prep_minutes=case when p_extra_minutes>0 then coalesce(o.prep_minutes,0)+p_extra_minutes else o.prep_minutes end,
    version=version+1 where id=o.id;
  update public.pickup_additions set status='accepted' where id=r.id;
  insert into public.audits(order_id,actor,reason,before_data,after_data)
    values(o.id,auth.uid(),'Pedido editado · Producto adicional',to_jsonb(o),jsonb_build_object('items',resolved,'ready_at',next_ready));
end $$;


commit;
