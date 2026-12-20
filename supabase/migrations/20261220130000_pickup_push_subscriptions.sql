begin;

create table public.pickup_push_subscriptions (
  order_id uuid not null references public.pickup_tracking_links(order_id) on delete cascade,
  token uuid not null,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  expires_at timestamptz not null,
  primary key (order_id, token, endpoint)
);
alter table public.pickup_push_subscriptions enable row level security;
revoke all on public.pickup_push_subscriptions from public, anon, authenticated;

create function public.register_pickup_push(p_token uuid, p_endpoint text, p_p256dh text, p_auth text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  link public.pickup_tracking_links;
begin
  select l.* into link
    from public.pickup_tracking_links l join public.orders o on o.id = l.order_id
    where l.token = p_token and l.expires_at > now() and o.delivered_at is null
    for update of l;
  if not found then return false; end if;
  if (select count(*) from public.pickup_push_subscriptions
      where order_id = link.order_id and token = p_token and endpoint <> p_endpoint) >= 12 then
    return false;
  end if;
  insert into public.pickup_push_subscriptions(order_id, token, endpoint, p256dh, auth, expires_at)
    values(link.order_id, p_token, p_endpoint, p_p256dh, p_auth, link.expires_at)
  on conflict (order_id, token, endpoint) do update
    set p256dh = excluded.p256dh, auth = excluded.auth, expires_at = excluded.expires_at;
  return true;
end $$;

revoke all on function public.register_pickup_push(uuid,text,text,text) from public, anon, authenticated;
do $$
begin
  if exists (select from pg_roles where rolname = 'service_role') then
    grant select, delete on public.pickup_push_subscriptions to service_role;
    grant execute on function public.register_pickup_push(uuid,text,text,text) to service_role;
    grant select on public.pickup_tracking_links, public.pickup_additions to service_role;
  end if;
end $$;

select cron.schedule('palatto-prune-pickup-push', '17 * * * *', $job$
  delete from public.pickup_push_subscriptions s
    where s.expires_at <= now() or exists (
      select 1 from public.pickup_tracking_links l join public.orders o on o.id = l.order_id
      where l.order_id = s.order_id and (l.token <> s.token or o.delivered_at is not null)
    )
$job$);
notify pgrst, 'reload schema';
commit;
