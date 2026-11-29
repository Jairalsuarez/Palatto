create table public.pickup_additions (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id uuid not null references public.products(id),
  quantity integer not null check (quantity between 1 and 10),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  created_at timestamptz not null default now()
);
create unique index pickup_additions_one_pending on public.pickup_additions(order_id) where status = 'pending';
create index pickup_additions_order_history on public.pickup_additions(order_id, created_at desc);
alter table public.pickup_additions enable row level security;
revoke all on public.pickup_additions from public, anon, authenticated;

create function public.pickup_addition_options(p_token uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'canRequest', not o.paid and o.delivered_at is null and not exists(select 1 from public.order_payments where order_id=o.id),
    'products', coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'price',price+coalesce(takeaway_fee,0)) order by name)
      from public.products where active), '[]'::jsonb),
    'latest', (select jsonb_build_object('name',p.name,'quantity',r.quantity,'status',r.status)
      from public.pickup_additions r join public.products p on p.id=r.product_id where r.order_id=o.id order by r.created_at desc limit 1))
  from public.pickup_tracking_links l join public.orders o on o.id=l.order_id
  where l.token=p_token and l.expires_at>now() and o.security_code_enabled
$$;

create function public.request_pickup_addition(p_token uuid, p_product uuid, p_quantity integer) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  select o1.* into o from public.pickup_tracking_links l join public.orders o1 on o1.id=l.order_id
    where l.token=p_token and l.expires_at>now() and o1.security_code_enabled for update of o1;
  if not found or o.paid or o.delivered_at is not null or exists(select 1 from public.order_payments where order_id=o.id) then
    raise exception 'Este pedido ya no admite productos adicionales.';
  end if;
  if p_quantity is null or p_quantity not between 1 and 10 or not exists(select 1 from public.products where id=p_product and active) then
    raise exception 'Elige un producto disponible y una cantidad válida.';
  end if;
  if exists(select 1 from public.pickup_additions where order_id=o.id and status='pending') then
    raise exception 'Ya hay una solicitud pendiente para este pedido.';
  end if;
  insert into public.pickup_additions(order_id,product_id,quantity) values(o.id,p_product,p_quantity);
end $$;

create function public.list_pickup_additions() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'number',o.number,'name',p.name,'quantity',r.quantity) order by r.created_at), '[]'::jsonb)
  from public.pickup_additions r join public.orders o on o.id=r.order_id join public.products p on p.id=r.product_id
  where public.current_app_role()='cocinero' and r.status='pending' and not o.paid and o.delivered_at is null
    and not exists(select 1 from public.order_payments where order_id=o.id)
$$;

create function public.resolve_pickup_addition(p_request uuid, p_accept boolean, p_extra_minutes integer) returns void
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
  if not exists(select 1 from jsonb_array_elements(o.items) i where i->>'product_id'=r.product_id::text) then
    requested := requested || jsonb_build_array(jsonb_build_object('product_id',r.product_id,'quantity',r.quantity,'takeaway_quantity',r.quantity));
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

revoke all on function public.pickup_addition_options(uuid), public.request_pickup_addition(uuid,uuid,integer),
  public.list_pickup_additions(), public.resolve_pickup_addition(uuid,boolean,integer) from public, anon, authenticated;
grant execute on function public.pickup_addition_options(uuid), public.request_pickup_addition(uuid,uuid,integer) to anon, authenticated;
grant execute on function public.list_pickup_additions(), public.resolve_pickup_addition(uuid,boolean,integer) to authenticated;
