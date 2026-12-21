begin;

create or replace function public.finish_paid_table_order() returns trigger
language plpgsql set search_path = '' as $$
declare
  pickup boolean := public.order_has_pickup(new.takeaway, new.items);
  closing_on_payment boolean := pickup and not old.paid and new.paid and new.delivered_at is not null;
begin
  if closing_on_payment and old.prep_paused_at is not null then
    raise exception 'Resuelve primero la solicitud de cambios.';
  end if;
  if pickup and not closing_on_payment and old.delivered_at is null and new.delivered_at is not null
    and old.status <> 'completado' then
    raise exception 'Espera a que el pedido quede listo antes de entregarlo.';
  end if;
  if not old.paid and new.paid and old.status = 'en_proceso' and not closing_on_payment then
    new.status := old.status;
    new.delivered_at := null;
    if new.prep_paused_at is null and (new.ready_at is null or new.ready_at <= clock_timestamp()) then
      new.status := 'completado';
      new.auto_ready_at := clock_timestamp();
    end if;
  end if;
  if not pickup and new.paid and new.status = 'completado' and new.delivered_at is null then
    new.delivered_at := clock_timestamp();
  end if;
  return new;
end $$;

create or replace function public.complete_elapsed_orders() returns void
language plpgsql set search_path = '' as $$
begin
  if not pg_try_advisory_xact_lock(81003) then return; end if;
  update public.orders
  set status = 'completado', auto_ready_at = now(), version = version + 1
  where status = 'en_proceso' and delivered_at is null and accepted_at is not null
    and prep_paused_at is null and ready_at <= now();
end $$;

create or replace function public.read_pickup_tracking(p_token uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'code', case when o.security_code_enabled then o.security_code end, 'readyRemindedAt', l.ready_reminded_at,
    'status', case when o.delivered_at is not null and public.order_has_pickup(o.takeaway,o.items) then 'delivered'
      when o.status = 'completado' then 'ready'
      else 'preparing' end,
    'readyAt', o.ready_at, 'pausedAt', o.prep_paused_at, 'paid', o.paid, 'takeaway', o.takeaway,
    'pickup', public.order_has_pickup(o.takeaway,o.items),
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

create or replace function public.kitchen_advance_order(p_id uuid,p_version integer) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  if public.current_app_role() is distinct from 'cocinero' then raise exception 'Solo cocina puede finalizar pedidos.'; end if;
  perform pg_advisory_xact_lock(81003);
  select * into o from public.orders where id=p_id for update;
  if not found or o.version is distinct from p_version then raise exception 'El pedido cambió. Actualiza e inténtalo de nuevo.'; end if;
  if o.status <> 'en_proceso' or o.delivered_at is not null or o.prep_paused_at is not null then
    raise exception 'Este pedido no está en preparación.';
  end if;
  if public.order_has_pickup(o.takeaway, o.items) then
    raise exception 'Los pedidos para llevar quedan listos al terminar su tiempo.';
  end if;
  update public.orders set status='completado', ready_at=now(), auto_ready_at=null, version=version+1 where id=p_id;
  insert into public.audits(order_id,actor,reason,before_data,after_data)
  values(p_id,auth.uid(),'Preparación finalizada',to_jsonb(o),jsonb_build_object('status','completado','ready_at',now()));
end $$;

create or replace function public.resend_pickup_ready(p_order_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  link_token uuid;
begin
  perform public.require_writer();
  update public.pickup_tracking_links l set ready_reminded_at = clock_timestamp()
    from public.orders o
    where o.id = p_order_id and l.order_id = o.id and o.status = 'completado'
      and o.delivered_at is null and l.expires_at > now()
      and public.order_has_pickup(o.takeaway,o.items)
      and (l.ready_reminded_at is null or l.ready_reminded_at <= clock_timestamp() - interval '15 seconds')
    returning l.token into link_token;
  if not found then
    raise exception 'El pedido debe estar listo, tener un enlace activo y esperar 15 segundos entre avisos.';
  end if;
  perform realtime.send('{}'::jsonb, 'ready-reminder', 'pickup:' || link_token::text, false);
end $$;

do $$
begin
  if exists (select from pg_available_extensions where name = 'pg_net') then
    create schema if not exists extensions;
    create extension if not exists pg_net with schema extensions;
  end if;
end $$;

create table public.pickup_ready_notices (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  ready_at timestamptz,
  queued_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now()
);
alter table public.pickup_ready_notices enable row level security;
revoke all on public.pickup_ready_notices from public, anon, authenticated;

create function public.queue_automatic_pickup_ready() returns trigger
language plpgsql security definer set search_path = '' as $$
declare link_token uuid;
begin
  select l.token into link_token from public.pickup_tracking_links l
    where l.order_id = new.id and l.expires_at > now();
  if not found then return new; end if;
  if exists (select from public.pickup_push_subscriptions s
      where s.order_id = new.id and s.token = link_token and s.expires_at > now()) then
    insert into public.pickup_ready_notices(order_id, ready_at) values (new.id, new.ready_at);
  end if;
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    begin
      perform realtime.send('{}'::jsonb, 'pickup-ready', 'pickup:' || link_token::text, false);
    exception when others then
      raise warning 'No se pudo emitir la actualización de seguimiento (%)', sqlstate;
    end;
  end if;
  return new;
end $$;
revoke all on function public.queue_automatic_pickup_ready() from public, anon, authenticated;

create trigger queue_automatic_pickup_ready
  after update of status on public.orders for each row
  when (old.status <> 'completado' and new.status = 'completado' and new.delivered_at is null
    and public.order_has_pickup(new.takeaway, new.items))
  execute function public.queue_automatic_pickup_ready();

create function public.claim_pickup_ready_notice(p_notice uuid) returns uuid
language sql security definer set search_path = '' as $$
  delete from public.pickup_ready_notices n using public.orders o
    where n.id = p_notice and n.order_id = o.id and n.queued_at > now() - interval '5 minutes'
      and o.status = 'completado' and o.delivered_at is null and o.prep_paused_at is null
      and o.ready_at is not distinct from n.ready_at and public.order_has_pickup(o.takeaway, o.items)
    returning n.order_id;
$$;
revoke all on function public.claim_pickup_ready_notice(uuid) from public, anon, authenticated;

do $$
begin
  if exists (select from pg_roles where rolname = 'service_role') then
    grant execute on function public.claim_pickup_ready_notice(uuid) to service_role;
  end if;
end $$;

create function public.dispatch_pickup_ready_notices() returns void
language plpgsql set search_path = '' as $$
declare
  endpoint text;
  notice_id uuid;
begin
  delete from public.pickup_ready_notices where queued_at <= now() - interval '5 minutes';
  if not exists (select from public.pickup_ready_notices where next_attempt_at <= now())
    or to_regnamespace('net') is null or to_regclass('vault.decrypted_secrets') is null then return; end if;
  select decrypted_secret into endpoint from vault.decrypted_secrets where name = 'palatto_pickup_ready_dispatch_url';
  if endpoint is null then return; end if;
  for notice_id in
    update public.pickup_ready_notices set next_attempt_at = now() + interval '20 seconds'
    where next_attempt_at <= now()
    returning id
  loop
    perform net.http_post(url := endpoint,
      body := jsonb_build_object('action', 'dispatch_pickup_ready', 'noticeId', notice_id),
      timeout_milliseconds := 8000);
  end loop;
end $$;
revoke all on function public.dispatch_pickup_ready_notices() from public, anon, authenticated;
select cron.schedule('palatto-dispatch-pickup-ready', '5 seconds', 'select public.dispatch_pickup_ready_notices()');

notify pgrst, 'reload schema';
commit;
