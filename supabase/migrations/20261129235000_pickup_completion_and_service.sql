begin;
create or replace function public.share_pickup_tracking(p_order_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare link_token uuid; snapshot jsonb;
begin
  perform public.require_writer();
  insert into public.pickup_tracking_links(order_id, expires_at)
    select id, now() + interval '24 hours'
    from public.orders where id = p_order_id and security_code_enabled and security_code is not null and delivered_at is null
  on conflict (order_id) do update set
    token = case when pickup_tracking_links.expires_at <= now() then gen_random_uuid() else pickup_tracking_links.token end,
    expires_at = excluded.expires_at
  returning token into link_token;
  if link_token is null then raise exception 'El pedido necesita un código de retiro.'; end if;
  snapshot := public.read_pickup_tracking(link_token);
  return snapshot || jsonb_build_object('token', link_token);
end $$;

create or replace function public.read_pickup_tracking(p_token uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'number', o.number, 'code', o.security_code,
    'status', case when o.delivered_at is not null then 'delivered' when o.status = 'completado' then 'ready' else 'preparing' end,
    'readyAt', o.ready_at, 'paid', o.paid, 'takeaway', o.takeaway,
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
revoke all on function public.share_pickup_tracking(uuid) from public, anon, authenticated;
revoke all on function public.read_pickup_tracking(uuid) from public, anon, authenticated;
grant execute on function public.share_pickup_tracking(uuid) to authenticated;
grant execute on function public.read_pickup_tracking(uuid) to anon, authenticated;

create function public.expire_delivered_pickup() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.pickup_tracking_links set expires_at = least(expires_at, new.delivered_at + interval '10 minutes')
    where order_id = new.id;
  return new;
end $$;
revoke all on function public.expire_delivered_pickup() from public, anon, authenticated;
create trigger expire_delivered_pickup after update of delivered_at on public.orders
for each row when (old.delivered_at is null and new.delivered_at is not null)
execute function public.expire_delivered_pickup();
update public.pickup_tracking_links l set expires_at = least(l.expires_at, o.delivered_at + interval '10 minutes')
from public.orders o where o.id = l.order_id and o.delivered_at is not null;
select cron.schedule('palatto-clear-expired-pickup', '* * * * *', $job$
  delete from public.pickup_tracking_links where expires_at <= now()
$job$);

alter table public.pickup_additions alter column product_id drop not null, add column takeaway boolean;
create or replace function public.pickup_addition_options(p_token uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'canRequest', not o.paid and o.delivered_at is null and not exists(select 1 from public.order_payments where order_id=o.id),
    'products', coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'price',price+coalesce(takeaway_fee,0)) order by name)
      from public.products where active), '[]'::jsonb),
    'latest', (select jsonb_build_object('name',p.name,'takeaway',r.takeaway,'quantity',r.quantity,'status',r.status)
      from public.pickup_additions r left join public.products p on p.id=r.product_id where r.order_id=o.id order by r.created_at desc limit 1))
  from public.pickup_tracking_links l join public.orders o on o.id=l.order_id
  where l.token=p_token and l.expires_at>now() and o.security_code_enabled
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
  insert into public.pickup_additions(order_id,product_id,quantity,takeaway) values(o.id,p_product,coalesce(p_quantity,1),p_takeaway);
end $$;

create or replace function public.list_pickup_additions() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'number',o.number,'name',p.name,'takeaway',r.takeaway,'quantity',r.quantity) order by r.created_at), '[]'::jsonb)
  from public.pickup_additions r join public.orders o on o.id=r.order_id left join public.products p on p.id=r.product_id
  where public.current_app_role()='cocinero' and r.status='pending' and not o.paid and o.delivered_at is null
    and not exists(select 1 from public.order_payments where order_id=o.id)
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
  next_ready := case when p_extra_minutes > 0 then greatest(now(),o.ready_at)+make_interval(mins=>p_extra_minutes) else o.ready_at end;
  update public.orders set items=resolved, takeaway=all_takeaway,
    status=case when p_extra_minutes>0 then 'en_proceso' else o.status end,
    accepted_at=case when p_extra_minutes>0 then coalesce(o.accepted_at,now()) else o.accepted_at end,
    ready_at=next_ready,
    prep_minutes=case when p_extra_minutes>0 then coalesce(o.prep_minutes,0)+p_extra_minutes else o.prep_minutes end,
    version=version+1 where id=o.id;
  update public.pickup_additions set status='accepted' where id=r.id;
  insert into public.audits(order_id,actor,reason,before_data,after_data)
    values(o.id,auth.uid(),'Pedido editado · Producto adicional',to_jsonb(o),jsonb_build_object('items',resolved,'ready_at',next_ready));
end $$;

revoke all on function public.pickup_addition_options(uuid), public.request_pickup_edit(uuid,uuid,integer,boolean),
  public.list_pickup_additions(), public.resolve_pickup_addition(uuid,boolean,integer) from public, anon, authenticated;
grant execute on function public.pickup_addition_options(uuid), public.request_pickup_edit(uuid,uuid,integer,boolean) to anon, authenticated;
grant execute on function public.list_pickup_additions(), public.resolve_pickup_addition(uuid,boolean,integer) to authenticated;

commit;
