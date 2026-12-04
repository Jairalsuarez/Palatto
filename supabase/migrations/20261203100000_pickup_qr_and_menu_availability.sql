begin;
alter table public.products add column if not exists sold_out_on date;
alter table public.pickup_tracking_links add column if not exists ready_reminded_at timestamptz;

create function public.set_product_sold_out_today(p_id uuid, p_sold_out boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(public.current_app_role() not in ('superadmin','administrador','cocinero'),true) then
    raise exception 'No tienes permiso para editar el menú.';
  end if;
  update public.products set sold_out_on = case when p_sold_out then (now() at time zone 'America/Guayaquil')::date end
  where id=p_id and active;
  if not found then raise exception 'El producto no está disponible.'; end if;
end $$;

create function public.resend_pickup_ready(p_order_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_writer();
  update public.pickup_tracking_links l set ready_reminded_at=clock_timestamp()
    from public.orders o
    where o.id=p_order_id and l.order_id=o.id and o.status='completado'
      and o.delivered_at is null and l.expires_at>now()
      and (l.ready_reminded_at is null or l.ready_reminded_at <= clock_timestamp()-interval '15 seconds');
  if not found then raise exception 'El pedido debe estar listo, tener un enlace activo y esperar 15 segundos entre avisos.'; end if;
end $$;

revoke all on function public.set_product_sold_out_today(uuid,boolean),public.resend_pickup_ready(uuid) from public,anon,authenticated;
grant execute on function public.set_product_sold_out_today(uuid,boolean),public.resend_pickup_ready(uuid) to authenticated;


create or replace function public.read_pickup_tracking(p_token uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'code', case when o.security_code_enabled then o.security_code end, 'readyRemindedAt', l.ready_reminded_at,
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
  where l.token = p_token and l.expires_at > now()
    and (o.delivered_at is null or o.delivered_at + interval '10 minutes' > now())
$$;

create or replace function public.share_pickup_tracking(p_order_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare link_token uuid; snapshot jsonb;
begin
  perform public.require_writer();
  insert into public.pickup_tracking_links(order_id, expires_at)
    select id, now() + interval '24 hours'
    from public.orders where id = p_order_id and delivered_at is null
  on conflict (order_id) do update set
    token = case when pickup_tracking_links.expires_at <= now() then gen_random_uuid() else pickup_tracking_links.token end,
    expires_at = excluded.expires_at
  returning token into link_token;
  if link_token is null then raise exception 'El pedido ya no admite un enlace de seguimiento.'; end if;
  snapshot := public.read_pickup_tracking(link_token);
  return snapshot || jsonb_build_object('token', link_token);
end $$;

create or replace function public.resolve_items(
  p_items jsonb,
  p_previous jsonb default '[]'::jsonb,
  p_takeaway boolean default false
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  result jsonb := '[]';
  v jsonb;
  p public.products;
  old jsonb;
  qty integer;
  tq integer;
  base integer;
  fee integer;
  is_drink boolean;
begin
  if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 100 then
    raise exception 'Añade entre 1 y 100 productos.';
  end if;
  if (select count(*) from jsonb_array_elements(p_items)) <> (select count(distinct value->>'product_id') from jsonb_array_elements(p_items)) then
    raise exception 'Producto duplicado.';
  end if;
  for v in select * from jsonb_array_elements(p_items) loop
    qty := (v->>'quantity')::integer;
    if qty is null or qty not between 1 and 99 then raise exception 'Cantidad inválida.'; end if;
    select value into old from jsonb_array_elements(p_previous) where value->>'product_id'=v->>'product_id';
    select * into p from public.products where id=(v->>'product_id')::uuid;
    if not found then raise exception 'El producto no existe.'; end if;
    if (old is null or qty>(old->>'quantity')::integer) and (not p.active or p.sold_out_on = (now() at time zone 'America/Guayaquil')::date) then
      raise exception 'El producto no está disponible.';
    end if;
    base := coalesce((old->>'base_price')::integer,(old->>'price')::integer,p.price);
    fee := case when old is null then p.takeaway_fee else coalesce((old->>'takeaway_fee')::integer,p.takeaway_fee) end;
    tq := coalesce((v->>'takeaway_quantity')::integer, case when coalesce(p_takeaway,false) then qty else 0 end);
    if tq < 0 or tq > qty then raise exception 'Cantidad para llevar inválida.'; end if;
    -- New products take their account from the catalog. An edit keeps its stored classification.
    is_drink := coalesce((old->>'is_drink')::boolean, old->>'business'='carreta', p.is_drink, false)
      or coalesce(old->>'business', p.business::text)='carreta';
    result := result || jsonb_build_array(jsonb_build_object(
      'product_id',p.id,
      'name',coalesce(old->>'name',p.name),
      'base_price',base,
      'takeaway_fee',fee,
      'takeaway_quantity',tq,
      'is_drink',is_drink,
      'price',base,
      'business',case when is_drink then 'carreta' else 'palatto' end,
      'quantity',qty
    ));
  end loop;
  return result;
end $$;

create or replace function public.pickup_addition_options(p_token uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'canRequest', not o.paid and o.delivered_at is null and not exists(select 1 from public.order_payments where order_id=o.id),
    'products', coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'price',price+coalesce(takeaway_fee,0)) order by name)
      from public.products where active and sold_out_on is distinct from (now() at time zone 'America/Guayaquil')::date), '[]'::jsonb),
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
    (p_quantity is null or p_quantity not between 1 and 10 or not exists(select 1 from public.products where id=p_product and active and sold_out_on is distinct from (now() at time zone 'America/Guayaquil')::date))) then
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

create or replace function public.save_product(
 p_id uuid,p_name text,p_price integer,p_active boolean,p_is_drink boolean default false,
 p_image_path text default null,p_takeaway_fee integer default 0,p_prep_minutes integer default 10
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(public.current_app_role() not in ('superadmin','administrador','cocinero'),true) then raise exception 'Solo administración puede editar el menú.'; end if;
  if p_image_path is not null and not exists(select 1 from storage.objects where bucket_id='menu-images' and name=p_image_path) then raise exception 'Sube una foto válida del producto.'; end if;
  if p_takeaway_fee is null or p_takeaway_fee<0 or p_takeaway_fee>1000000 then raise exception 'La tarifa para llevar no es válida.'; end if;
  if p_prep_minutes is null or p_prep_minutes not between 1 and 180 then raise exception 'El tiempo debe estar entre 1 y 180 minutos.'; end if;
  insert into public.products(id,name,price,business,category,active,image_path,takeaway_fee,is_drink,prep_minutes)
  values(coalesce(p_id,gen_random_uuid()),trim(p_name),p_price,case when coalesce(p_is_drink,false) then 'carreta'::public.business else 'palatto'::public.business end,
    case when coalesce(p_is_drink,false) then 'Aguas y colas' else 'General' end,p_active,p_image_path,coalesce(p_takeaway_fee,0),coalesce(p_is_drink,false),p_prep_minutes)
  on conflict(id) do update set name=excluded.name,price=excluded.price,business=excluded.business,category=excluded.category,
    active=excluded.active,image_path=excluded.image_path,takeaway_fee=excluded.takeaway_fee,is_drink=excluded.is_drink,prep_minutes=excluded.prep_minutes;
end $$;

create or replace function public.delete_product(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(public.current_app_role() not in ('superadmin','administrador','cocinero'),true) then
    raise exception 'Solo administración puede eliminar productos.';
  end if;
  -- Borrado lógico: los pedidos guardan una copia de nombre, precio y tarifa.
  update public.products set active=false where id=p_id;
  if not found then raise exception 'El producto ya no existe.'; end if;
end $$;

create or replace function public.set_app_setting(p_key text,p_value text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(public.current_app_role() not in ('superadmin','administrador'),true)
    and not coalesce(public.current_app_role()='cocinero' and trim(p_key) in ('drinks_reset_at','drinks_balance_offset'),false) then raise exception 'Solo administración puede cambiar la configuración.'; end if;
  if p_key is null or length(trim(p_key)) not between 1 and 60 then raise exception 'Clave de configuración inválida.'; end if;
  insert into public.app_settings(key,value,updated_at,updated_by) values(trim(p_key),left(coalesce(p_value,''),500),now(),auth.uid())
  on conflict(key) do update set value=excluded.value,updated_at=now(),updated_by=auth.uid();
end $$;

drop policy if exists upload_menu_images on storage.objects;
create policy upload_menu_images on storage.objects for insert to authenticated
  with check(bucket_id='menu-images' and (storage.foldername(name))[1]=(select auth.uid())::text
    and (select public.current_app_role()) in ('superadmin','administrador','cocinero'));
notify pgrst,'reload schema';
commit;
