create or replace function public.create_order(
  p_customer text,
  p_notes text,
  p_items jsonb,
  p_takeaway boolean default false,
  p_prep_minutes integer default null,
  p_ask_kitchen boolean default false
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  oid uuid;
  resolved jsonb;
  d date := (now() at time zone 'America/Guayaquil')::date;
  n integer;
  all_takeaway boolean;
  has_food boolean;
  queue_until timestamptz := now();
  starts_at timestamptz;
  finishes_at timestamptz;
begin
  if public.current_app_role() is distinct from 'mesera' and public.current_app_role() is distinct from 'mesero'
     and public.current_app_role() is distinct from 'administrador' and public.current_app_role() is distinct from 'superadmin'
     and public.current_app_role() is distinct from 'cocinero' then
    raise exception 'No tienes permiso para registrar pedidos.';
  end if;
  if p_customer is null or length(trim(p_customer)) not between 1 and 120 then raise exception 'Escribe un nombre o número de mesa válido.'; end if;
  perform pg_advisory_xact_lock(81001);
  select coalesce(max(number),0)+1 into n from public.orders where order_day=d;
  resolved := public.resolve_items(p_items,'[]'::jsonb,coalesce(p_takeaway,false));
  select exists(select 1 from jsonb_array_elements(resolved) i where not coalesce((i->>'is_drink')::boolean,false)) into has_food;
  if has_food and not coalesce(p_ask_kitchen,false) and (p_prep_minutes is null or p_prep_minutes not between 1 and 240) then
    raise exception 'Indica un tiempo de preparación entre 1 y 240 minutos.';
  end if;
  if not has_food then p_prep_minutes := null; p_ask_kitchen := false; end if;
  select coalesce(bool_and((i->>'takeaway_quantity')::integer >= (i->>'quantity')::integer),false)
    into all_takeaway from jsonb_array_elements(resolved) i;

  if has_food and not coalesce(p_ask_kitchen,false) then
    perform pg_advisory_xact_lock(81003);
    -- The selected minutes already include the wait shown in the app.
    finishes_at := now() + make_interval(mins=>p_prep_minutes);
    select greatest(now(), coalesce(max(
      ready_at + coalesce(greatest(now() - prep_paused_at, interval '0 seconds'), interval '0 seconds')
    ), now())) into queue_until
    from public.orders
    where delivered_at is null and status='en_proceso' and ready_at is not null and accepted_at is not null;
    starts_at := least(queue_until, finishes_at - interval '1 minute');
  end if;

  insert into public.orders(number,order_day,customer,notes,items,created_by,takeaway,prep_minutes,prep_requested,accepted_at,ready_at)
    values(n,d,trim(p_customer),left(coalesce(p_notes,''),2000),resolved,auth.uid(),all_takeaway,
      case when p_ask_kitchen then null else p_prep_minutes end,p_ask_kitchen,starts_at,finishes_at)
    returning id into oid;
  return oid;
end $$;
