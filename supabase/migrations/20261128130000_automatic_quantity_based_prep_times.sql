-- Replace the cook-approval flow with a server-enforced, quantity-aware kitchen queue.
create or replace function public.estimate_prep_workload(p_items jsonb)
returns integer
language sql
immutable
set search_path = ''
as $$
  with food_lines as (
    select coalesce(nullif(item->>'product_id',''), lower(trim(coalesce(item->>'name','producto')))) as product_key,
           greatest(0, coalesce((item->>'quantity')::integer, 0)) as quantity
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) item
    where not coalesce((item->>'is_drink')::boolean, false)
      and coalesce(item->>'business','palatto') <> 'carreta'
  ), grouped as (
    select product_key, sum(quantity)::integer as quantity
    from food_lines
    group by product_key
  ), totals as (
    select count(*)::integer as product_types, coalesce(sum(quantity),0)::integer as units
    from grouped where quantity > 0
  )
  select case when product_types=0 then 0
    else least(240, 10 + greatest(0,product_types-1)*5 + greatest(0,units-product_types)*2)
  end
  from totals
$$;
revoke all on function public.estimate_prep_workload(jsonb) from public,anon,authenticated;

drop function if exists public.create_order(text,text,jsonb,boolean,integer,boolean);
drop function if exists public.create_order(text,text,jsonb,boolean,integer);
create function public.create_order(
  p_customer text,
  p_notes text,
  p_items jsonb,
  p_takeaway boolean default false,
  p_prep_minutes integer default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  oid uuid;
  resolved jsonb;
  d date := (now() at time zone 'America/Guayaquil')::date;
  n integer;
  all_takeaway boolean;
  has_food boolean;
  own_minutes integer;
  queued public.orders;
  queue_until timestamptz := now();
  starts_at timestamptz;
  finishes_at timestamptz;
begin
  if public.current_app_role() is null or public.current_app_role() not in ('mesera','mesero','administrador','superadmin','cocinero') then
    raise exception 'No tienes permiso para registrar pedidos.';
  end if;
  if p_customer is null or length(trim(p_customer)) not between 1 and 120 then
    raise exception 'Escribe un nombre o número de mesa válido.';
  end if;

  perform pg_advisory_xact_lock(81001);
  perform pg_advisory_xact_lock(81003);
  select coalesce(max(number),0)+1 into n from public.orders where order_day=d;
  resolved := public.resolve_items(p_items,'[]'::jsonb,coalesce(p_takeaway,false));
  own_minutes := public.estimate_prep_workload(resolved);
  has_food := own_minutes > 0;
  if has_food and p_prep_minutes is not null and p_prep_minutes not between 1 and 240 then
    raise exception 'El tiempo manual debe estar entre 1 y 240 minutos.';
  end if;

  select coalesce(bool_and((i->>'takeaway_quantity')::integer >= (i->>'quantity')::integer),false)
    into all_takeaway from jsonb_array_elements(resolved) i;

  if has_food then
    for queued in
      select * from public.orders
      where delivered_at is null and status='en_proceso'
        and public.estimate_prep_workload(items) > 0
      order by created_at,id
      for update
    loop
      if queued.ready_at is not null and queued.ready_at > now() then
        queue_until := greatest(queue_until,queued.ready_at);
      elsif queued.accepted_at is null then
        queue_until := queue_until + make_interval(mins => public.estimate_prep_workload(queued.items));
      end if;
    end loop;
    finishes_at := greatest(queue_until + make_interval(mins => own_minutes),
      now() + make_interval(mins => coalesce(p_prep_minutes,own_minutes)));
    starts_at := greatest(queue_until, finishes_at - make_interval(mins => own_minutes));
    p_prep_minutes := greatest(1,ceil(extract(epoch from (finishes_at-now()))/60)::integer);
  else
    p_prep_minutes := null;
  end if;

  insert into public.orders(number,order_day,customer,notes,items,created_by,takeaway,prep_minutes,accepted_at,ready_at)
    values(n,d,trim(p_customer),left(coalesce(p_notes,''),2000),resolved,auth.uid(),all_takeaway,
      p_prep_minutes,starts_at,finishes_at)
    returning id into oid;
  return oid;
end $$;
revoke all on function public.create_order(text,text,jsonb,boolean,integer) from public,anon,authenticated;
grant execute on function public.create_order(text,text,jsonb,boolean,integer) to authenticated;

drop function if exists public.create_order_with_pickup_code(text,text,jsonb,boolean,integer,boolean,boolean);
drop function if exists public.create_order_with_pickup_code(text,text,jsonb,boolean,integer,boolean);
create function public.create_order_with_pickup_code(
  p_customer text,p_notes text,p_items jsonb,p_takeaway boolean default false,
  p_prep_minutes integer default null,p_ask_kitchen boolean default false,p_require_pickup_code boolean default false
) returns uuid language plpgsql security definer set search_path = '' as $$
declare oid uuid;
begin
  if coalesce(p_ask_kitchen,false) then raise exception 'La solicitud de tiempo de cocina ya no está disponible.'; end if;
  oid := public.create_order(p_customer,p_notes,p_items,p_takeaway,p_prep_minutes);
  if coalesce(p_require_pickup_code,false) then
    update public.orders set security_code_enabled=true,security_code=lpad(floor(random()*100)::integer::text,2,'0')
    where id=oid and created_by=auth.uid();
    if not found then raise exception 'No se pudo asignar el código de retiro.'; end if;
  end if;
  return oid;
end $$;
revoke all on function public.create_order_with_pickup_code(text,text,jsonb,boolean,integer,boolean,boolean) from public,anon;
grant execute on function public.create_order_with_pickup_code(text,text,jsonb,boolean,integer,boolean,boolean) to authenticated;

-- Drop the old approval APIs and guards; no order should wait for a cook response.
drop trigger if exists guard_pending_kitchen_request_changes on public.orders;
drop trigger if exists guard_pending_kitchen_split_payment on public.order_payments;
drop function if exists public.guard_pending_kitchen_request_changes();
drop function if exists public.guard_pending_kitchen_split_payment();
drop function if exists public.kitchen_reject_order(uuid,integer);
drop function if exists public.kitchen_accept_order(uuid,integer,integer);
drop function if exists public.kitchen_estimate_minutes(uuid);

-- Existing unaccepted kitchen orders are scheduled in arrival order during migration.
do $$
declare queued public.orders; queue_until timestamptz := now(); workload integer;
begin
  perform pg_advisory_xact_lock(81001);
  perform pg_advisory_xact_lock(81003);
  for queued in select * from public.orders
    where delivered_at is null and status='en_proceso'
      and public.estimate_prep_workload(items)>0
    order by created_at,id for update
  loop
    workload := public.estimate_prep_workload(queued.items);
    if queued.accepted_at is null then
      update public.orders set accepted_at=queue_until,
        ready_at=queue_until+make_interval(mins=>workload),prep_minutes=ceil(extract(epoch from (queue_until+make_interval(mins=>workload)-now()))/60)::integer,
        prep_requested=false,prep_rejected=false,version=version+1
      where id=queued.id;
      queue_until := queue_until+make_interval(mins=>workload);
    elsif queued.ready_at is not null and queued.ready_at>now() then
      queue_until := greatest(queue_until,queued.ready_at);
    end if;
  end loop;
end $$;

-- Keep legacy flags temporarily for compatibility with an already deployed push function.
update public.orders set prep_requested=false,prep_rejected=false where prep_requested or prep_rejected;
notify pgrst,'reload schema';
