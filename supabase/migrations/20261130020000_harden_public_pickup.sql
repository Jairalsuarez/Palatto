begin;
revoke execute on function public.request_pickup_addition(uuid,uuid,integer) from public, anon, authenticated;
create or replace function public.read_pickup_tracking(p_token uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'code', o.security_code,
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
create or replace function public.request_pickup_edit(p_token uuid, p_product uuid, p_quantity integer, p_takeaway boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  select o1.* into o from public.pickup_tracking_links l join public.orders o1 on o1.id=l.order_id
    where l.token=p_token and l.expires_at>now() and o1.security_code_enabled for update of o1;
  if not found or o.paid or o.delivered_at is not null or exists(select 1 from public.order_payments where order_id=o.id) then
    raise exception 'Este pedido ya no admite productos adicionales.';
  end if;
  if (p_product is null and p_takeaway is null) or (p_product is not null and
    (p_quantity is null or p_quantity not between 1 and 10 or not exists(select 1 from public.products where id=p_product and active))) then
    raise exception 'Elige un producto disponible y una cantidad válida.';
  end if;
  if exists(select 1 from public.pickup_additions where order_id=o.id and status='pending') then
    raise exception 'Ya hay una solicitud pendiente para este pedido.';
  end if;
  if exists(select 1 from public.pickup_additions
    where order_id=o.id and created_at > clock_timestamp() - interval '15 seconds') then
    raise exception 'Espera unos segundos antes de enviar otro cambio.';
  end if;
  insert into public.pickup_additions(order_id,product_id,quantity,takeaway) values(o.id,p_product,coalesce(p_quantity,1),p_takeaway);
end $$;


commit;
