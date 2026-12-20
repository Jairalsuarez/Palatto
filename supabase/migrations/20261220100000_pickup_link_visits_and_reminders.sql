begin;

alter table public.orders add column if not exists pickup_whatsapp_opened_at timestamptz;

create or replace function public.open_whatsapp_pickup_tracking(p_token uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  update public.orders o set pickup_whatsapp_opened_at = clock_timestamp()
    from public.pickup_tracking_links l
    where l.token = p_token and l.order_id = o.id and l.expires_at > now()
      and o.pickup_whatsapp_shared_at is not null and o.pickup_whatsapp_opened_at is null
      and (o.delivered_at is null or o.delivered_at + interval '10 minutes' > now());
  return public.read_pickup_tracking(p_token);
end $$;

revoke all on function public.open_whatsapp_pickup_tracking(uuid) from public, anon, authenticated;
grant execute on function public.open_whatsapp_pickup_tracking(uuid) to anon, authenticated;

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
      and not (o.auto_ready_at is not null and o.pickup_whatsapp_shared_at is not null)
      and (l.ready_reminded_at is null or l.ready_reminded_at <= clock_timestamp() - interval '15 seconds')
    returning l.token into link_token;
  if not found then
    raise exception 'El pedido debe estar listo, tener un enlace activo y esperar 15 segundos entre avisos.';
  end if;
  perform realtime.send('{}'::jsonb, 'ready-reminder', 'pickup:' || link_token::text, false);
end $$;

notify pgrst, 'reload schema';
commit;
