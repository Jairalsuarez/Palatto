begin;

alter table public.orders add column pickup_whatsapp_shared_at timestamptz;

create function public.share_pickup_whatsapp(p_order_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  target public.orders;
begin
  perform public.require_writer();
  select * into target from public.orders where id = p_order_id for update;
  if not found or target.delivered_at is not null or not public.order_has_pickup(target.takeaway,target.items) then
    raise exception 'El pedido ya no admite un enlace de retiro por WhatsApp.';
  end if;
  if target.pickup_whatsapp_shared_at is null then
    update public.orders set pickup_whatsapp_shared_at = clock_timestamp(), version = version + 1
    where id = p_order_id;
  end if;
  return public.share_pickup_tracking(p_order_id);
end $$;
revoke all on function public.share_pickup_whatsapp(uuid) from public,anon,authenticated;
grant execute on function public.share_pickup_whatsapp(uuid) to authenticated;

create or replace function public.finish_paid_table_order() returns trigger
language plpgsql set search_path = '' as $$
declare
  pickup boolean := public.order_has_pickup(new.takeaway,new.items);
  manual_pickup boolean := pickup and new.pickup_whatsapp_shared_at is not null;
  reached_end boolean := new.prep_paused_at is null and (new.ready_at is null or new.ready_at <= clock_timestamp());
begin
  if manual_pickup and old.delivered_at is null and new.delivered_at is not null
    and (old.status <> 'completado' or old.auto_ready_at is not null) then
    raise exception 'Marca el pedido como Listo antes de entregarlo.';
  end if;
  if not old.paid and new.paid and old.status = 'en_proceso' and (new.delivered_at is null or not pickup) then
    -- Older payment flows set preparation to completado when closing the bill.
    new.status := old.status;
    new.delivered_at := null;
    if not manual_pickup and reached_end then
      new.status := 'completado';
      new.auto_ready_at := clock_timestamp();
    end if;
  end if;
  if new.paid and new.status = 'completado' and new.delivered_at is null and not manual_pickup then
    new.delivered_at := clock_timestamp();
  end if;
  return new;
end $$;

create function public.complete_elapsed_orders() returns void
language plpgsql set search_path = '' as $$
begin
  if not pg_try_advisory_xact_lock(81003) then return; end if;
  update public.orders o
  set status = 'completado', auto_ready_at = now(), version = version + 1
  where o.status = 'en_proceso' and o.delivered_at is null and o.accepted_at is not null
    and o.prep_paused_at is null and o.ready_at <= now()
    and (not public.order_has_pickup(o.takeaway,o.items)
      or (o.paid and o.pickup_whatsapp_shared_at is null));
end $$;
revoke all on function public.complete_elapsed_orders() from public,anon,authenticated;
select cron.schedule('palatto-auto-ready-orders', '5 seconds', 'select public.complete_elapsed_orders()');

create or replace function public.read_pickup_tracking(p_token uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'code', case when o.security_code_enabled then o.security_code end, 'readyRemindedAt', l.ready_reminded_at,
    'status', case when o.delivered_at is not null and public.order_has_pickup(o.takeaway,o.items) then 'delivered'
      when o.status = 'completado' and not (o.auto_ready_at is not null and o.pickup_whatsapp_shared_at is not null) then 'ready'
      else 'preparing' end,
    'readyAt', o.ready_at, 'pausedAt', o.prep_paused_at, 'paid', o.paid, 'takeaway', o.takeaway,
    'pickup', public.order_has_pickup(o.takeaway,o.items),
    'requiresKitchenConfirmation', o.pickup_whatsapp_shared_at is not null and public.order_has_pickup(o.takeaway,o.items),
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
