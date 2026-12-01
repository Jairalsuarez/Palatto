begin;

create function public.record_cash_movement(
  p_id uuid,
  p_business public.business,
  p_amount integer,
  p_method public.payment_method,
  p_reason text,
  p_kind text default null,
  p_receipt text default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  balance bigint;
  kind text := coalesce(nullif(trim(p_kind), ''), case when p_amount > 0 then 'ingreso' else 'gasto' end);
  reason text := trim(p_reason);
  previous public.movements;
begin
  if not public.can_manage_cash(p_business) then
    raise exception 'No tienes permiso para ajustar esta caja.';
  end if;
  if p_business is null or p_method is null then
    raise exception 'Elige una caja y un medio de pago.';
  end if;
  if p_id is null or reason is null or length(reason) not between 3 and 450 then
    raise exception 'Indica una referencia y un motivo válidos.';
  end if;
  if p_amount is null or p_amount = 0 or abs(p_amount::bigint) > 100000000 then
    raise exception 'Importe inválido.';
  end if;
  if kind not in ('ingreso','gasto','retiro') then
    raise exception 'Tipo de movimiento inválido.';
  end if;
  if kind = 'ingreso' and p_amount < 0 then
    raise exception 'El ingreso debe ser un importe positivo.';
  end if;
  if kind in ('gasto','retiro') and p_amount > 0 then
    raise exception 'El gasto o retiro debe ser un importe negativo.';
  end if;

  perform pg_advisory_xact_lock(81001);
  select * into previous from public.movements m where m.id = p_id;
  if found then
    if previous.actor = auth.uid() and previous.business = p_business
      and previous.method = p_method and previous.amount = p_amount
      and previous.kind = kind and previous.reason = reason
      and previous.receipt is not distinct from p_receipt
      and previous.order_id is null and previous.transfer_id is null then
      return p_id;
    end if;
    raise exception 'Esta referencia de movimiento ya está en uso.';
  end if;
  if p_amount < 0 then
    select coalesce(sum(m.amount), 0) into balance
    from public.movements m
    where m.business = p_business and m.method = p_method;
    if balance + p_amount < 0 then
      raise exception 'El retiro supera el saldo disponible de ese medio de pago en esta caja.';
    end if;
  end if;

  if p_receipt is not null then perform public.check_receipt(p_receipt); end if;
  insert into public.movements(id,business,amount,method,reason,actor,kind,receipt)
  values(p_id,p_business,p_amount,p_method,reason,auth.uid(),kind,p_receipt);
  return p_id;
end $$;

-- Keep the installed RPC's return type. Some installations exposed void.
do $compat$
declare
  legacy_return regtype;
begin
  select prorettype::regtype into strict legacy_return from pg_proc
    where oid = 'public.cash_movement(public.business,integer,public.payment_method,text,text,text)'::regprocedure;
  if legacy_return not in ('uuid'::regtype, 'void'::regtype) then
    raise exception 'Tipo de retorno inesperado para cash_movement: %', legacy_return;
  end if;
  execute format($wrapper$
    create or replace function public.cash_movement(
      p_business public.business,
      p_amount integer,
      p_method public.payment_method,
      p_reason text,
      p_kind text default null,
      p_receipt text default null
    ) returns %s
    language sql security invoker set search_path = '' as $fn$
      select public.record_cash_movement(gen_random_uuid(),p_business,p_amount,p_method,p_reason,p_kind,p_receipt);
    $fn$;
  $wrapper$, legacy_return);
end $compat$;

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
    if (old is null or qty>(old->>'quantity')::integer) and not p.active then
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

-- Installed clients can still use the original single-method payment RPC.
-- Reuse the modern ledger allocation while preserving its completion behavior.
create or replace function public.pay_order(
  p_id uuid,
  p_version integer,
  p_method public.payment_method,
  p_received integer,
  p_receipt text default null,
  p_total integer default null,
  p_reason text default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders;
  original_amount integer;
  final_amount integer;
begin
  if coalesce(public.current_app_role() not in ('mesera','mesero','administrador','superadmin','cocinero'),true) then
    raise exception 'No tienes permiso para cobrar pedidos.';
  end if;
  perform pg_advisory_xact_lock(81001);
  select * into o from public.orders where id = p_id for update;
  if not found or o.version is distinct from p_version then
    raise exception 'El pedido cambió. Actualiza y vuelve a intentarlo.';
  end if;
  if o.paid then raise exception 'Este pedido ya está cobrado.'; end if;
  if exists(select 1 from public.order_payments where order_id = p_id) then
    raise exception 'Este pedido tiene pagos divididos. Cobra el resto desde Dividir cuenta.';
  end if;
  if p_method is null then raise exception 'Selecciona el método de pago.'; end if;

  select coalesce(sum(
    (i->>'price')::integer * (i->>'quantity')::integer +
    coalesce((i->>'takeaway_fee')::integer, 0) * coalesce((i->>'takeaway_quantity')::integer, 0)
  ), 0)::integer into original_amount
  from jsonb_array_elements(o.items) i;
  final_amount := coalesce(p_total, original_amount);
  if final_amount not between 1 and 100000000 then
    raise exception 'El total debe ser un importe mayor a cero.';
  end if;
  if p_method = 'efectivo' and (p_received is null or p_received < final_amount) then
    raise exception 'Efectivo insuficiente.';
  end if;

  perform public.collect_order(
    p_id, p_version,
    case when p_method = 'efectivo' then final_amount else 0 end,
    case when p_method = 'transferencia' then final_amount else 0 end,
    p_received, p_receipt, final_amount, false
  );
  update public.orders set status = 'completado', split_payment = false where id = p_id;
  update public.audits
  set after_data = after_data || jsonb_build_object(
    'status', 'completado', 'received', p_received,
    'change', case when p_method = 'efectivo' then p_received - final_amount else 0 end,
    'original_total', original_amount, 'adjustment', final_amount - original_amount
  )
  where order_id = p_id and actor = auth.uid() and reason = 'Cobro: ' || p_method
    and created_at = now() and before_data = to_jsonb(o);
end $$;

revoke all on function public.cash_movement(public.business,integer,public.payment_method,text,text,text),
  public.record_cash_movement(uuid,public.business,integer,public.payment_method,text,text,text),
  public.pay_order(uuid,integer,public.payment_method,integer,text,integer,text) from public,anon,authenticated;
grant execute on function public.cash_movement(public.business,integer,public.payment_method,text,text,text),
  public.record_cash_movement(uuid,public.business,integer,public.payment_method,text,text,text),
  public.pay_order(uuid,integer,public.payment_method,integer,text,integer,text) to authenticated;
notify pgrst, 'reload schema';

commit;
