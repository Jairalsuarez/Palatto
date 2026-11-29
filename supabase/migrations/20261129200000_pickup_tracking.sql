create table public.pickup_tracking_links (
  order_id uuid primary key references public.orders(id) on delete cascade,
  token uuid not null unique default gen_random_uuid(),
  expires_at timestamptz not null
);
alter table public.pickup_tracking_links enable row level security;
revoke all on public.pickup_tracking_links from public, anon, authenticated;

create function public.share_pickup_tracking(p_order_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare link_token uuid; snapshot jsonb;
begin
  perform public.require_writer();
  insert into public.pickup_tracking_links(order_id, expires_at)
    select id, now() + interval '24 hours'
    from public.orders where id = p_order_id and security_code_enabled and security_code is not null
  on conflict (order_id) do update set
    token = case when pickup_tracking_links.expires_at <= now() then gen_random_uuid() else pickup_tracking_links.token end,
    expires_at = excluded.expires_at
  returning token into link_token;
  if link_token is null then raise exception 'El pedido necesita un código de retiro.'; end if;
  snapshot := public.read_pickup_tracking(link_token);
  return snapshot || jsonb_build_object('token', link_token);
end $$;

create function public.read_pickup_tracking(p_token uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'number', o.number, 'code', o.security_code,
    'status', case when o.delivered_at is not null then 'delivered' when o.status = 'completado' then 'ready' else 'preparing' end,
    'readyAt', o.ready_at, 'paid', o.paid,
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
$$;
revoke all on function public.share_pickup_tracking(uuid) from public, anon, authenticated;
revoke all on function public.read_pickup_tracking(uuid) from public, anon, authenticated;
grant execute on function public.share_pickup_tracking(uuid) to authenticated;
grant execute on function public.read_pickup_tracking(uuid) to anon, authenticated;
