alter table public.orders
  add column if not exists security_code_shared_at timestamptz;

create or replace function public.mark_order_pickup_code_shared(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.orders;
  shared_at_value timestamptz := now();
begin
  perform public.require_writer();
  select * into target from public.orders where id = p_id for update;
  if not found then raise exception 'No se encontró el pedido.'; end if;
  if not target.security_code_enabled or target.security_code is null then
    raise exception 'El pedido no tiene un código de retiro.';
  end if;

  update public.orders
    set security_code_shared_at = shared_at_value, version = version + 1
    where id = p_id;
  insert into public.audits(order_id, actor, reason, before_data, after_data)
    values (p_id, auth.uid(), 'Código de retiro compartido', to_jsonb(target),
      jsonb_build_object('security_code_shared_at', shared_at_value));
end;
$$;

revoke all on function public.mark_order_pickup_code_shared(uuid) from public, anon;
grant execute on function public.mark_order_pickup_code_shared(uuid) to authenticated;

alter table public.push_subscriptions
  add column if not exists notification_preferences jsonb not null default
    '{"orders":true,"cash":true,"menu":false,"supplies":false,"account":false}'::jsonb,
  add constraint push_subscriptions_preferences_object
    check (jsonb_typeof(notification_preferences) = 'object');

notify pgrst, 'reload schema';
