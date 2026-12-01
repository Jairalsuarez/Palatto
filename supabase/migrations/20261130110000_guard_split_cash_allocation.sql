begin;

create or replace function public.add_split_payment_by_service(
  p_id uuid, p_version integer, p_label text, p_items jsonb,
  p_method public.payment_method, p_received integer, p_receipt text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  order_row public.orders;
  selection jsonb;
  item jsonb;
  label text;
  line_qty integer;
  assigned_qty integer;
  assigned_takeaway integer;
  available integer;
  take_available integer;
  serve_available integer;
  take_qty integer;
  fee integer;
  line_amount integer;
  part_items jsonb := '[]'::jsonb;
  part_amount integer := 0;
  drinks_amount integer := 0;
  selected_qty integer := 0;
  total_amount integer;
  total_qty integer;
  paid_amount integer;
  paid_qty integer;
  amount_left integer;
  closes_order boolean;
  receipt_path text;
begin
  if coalesce(public.current_app_role() not in ('mesera','mesero','administrador','superadmin','cocinero'),true) then
    raise exception 'No tienes permiso para registrar pagos.';
  end if;
  perform pg_advisory_xact_lock(81001);
  select * into order_row from public.orders where id=p_id for update;
  if not found or order_row.version is distinct from p_version then
    raise exception 'El pedido cambió. Actualiza la pantalla e inténtalo de nuevo.';
  end if;
  if order_row.paid then raise exception 'Este pedido ya está cobrado.'; end if;
  if p_method is null then raise exception 'Selecciona el método de pago.'; end if;
  label := trim(coalesce(p_label,''));
  if length(label) not between 1 and 60 then raise exception 'Escribe el nombre de la persona.'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'Elige al menos un producto para esta persona.'; end if;
  if jsonb_array_length(p_items)=0 then raise exception 'Elige al menos un producto para esta persona.'; end if;
  if jsonb_array_length(p_items)<>(select count(distinct value->>'product_id') from jsonb_array_elements(p_items)) then
    raise exception 'Producto duplicado o inválido en la división.';
  end if;

  for selection in select * from jsonb_array_elements(p_items) loop
    line_qty := (selection->>'quantity')::integer;
    if line_qty is null or line_qty not between 1 and 99 then raise exception 'Cantidad inválida.'; end if;
    select value into item from jsonb_array_elements(order_row.items) where value->>'product_id'=selection->>'product_id';
    if item is null then raise exception 'Ese producto no está en el pedido.'; end if;
    select coalesce(sum((line->>'quantity')::integer),0), coalesce(sum((line->>'takeaway_quantity')::integer),0)
      into assigned_qty, assigned_takeaway
      from public.order_payments payment cross join lateral jsonb_array_elements(payment.items) line
      where payment.order_id=order_row.id and line->>'product_id'=selection->>'product_id';
    available := (item->>'quantity')::integer-assigned_qty;
    if line_qty>available then raise exception 'Solo quedan % de %.',available,item->>'name'; end if;
    take_available := greatest(0,least(available,coalesce((item->>'takeaway_quantity')::integer,0)-assigned_takeaway));
    serve_available := available-take_available;
    -- Older clients sent quantities only and selected the takeaway units first.
    take_qty := case when selection ? 'takeaway_quantity' then (selection->>'takeaway_quantity')::integer
      else least(line_qty,take_available) end;
    if take_qty is null or take_qty<0 or take_qty>line_qty or take_qty>take_available or line_qty-take_qty>serve_available then
      raise exception 'La cantidad para servir o para llevar supera lo que queda de %.',item->>'name';
    end if;
    fee := coalesce((item->>'takeaway_fee')::integer,0);
    line_amount := (item->>'price')::integer*line_qty+fee*take_qty;
    part_amount := part_amount+line_amount;
    if item->>'business'='carreta' or coalesce((item->>'is_drink')::boolean,false) then
      drinks_amount := drinks_amount+line_amount;
    end if;
    selected_qty := selected_qty+line_qty;
    part_items := part_items||jsonb_build_array(jsonb_build_object(
      'product_id',item->>'product_id','name',item->>'name','price',(item->>'price')::integer,
      'base_price',(item->>'price')::integer,'takeaway_fee',fee,'takeaway_quantity',take_qty,
      'is_drink',coalesce((item->>'is_drink')::boolean,false),'business',item->>'business','quantity',line_qty
    ));
  end loop;

  select coalesce(sum((i->>'price')::integer*(i->>'quantity')::integer+
      coalesce((i->>'takeaway_fee')::integer,0)*coalesce((i->>'takeaway_quantity')::integer,0)),0),
    coalesce(sum((i->>'quantity')::integer),0)
    into total_amount,total_qty from jsonb_array_elements(order_row.items) i;
  select coalesce(sum(amount),0) into paid_amount from public.order_payments where order_id=order_row.id;
  select coalesce(sum((line->>'quantity')::integer),0) into paid_qty
    from public.order_payments payment cross join lateral jsonb_array_elements(payment.items) line
    where payment.order_id=order_row.id;
  amount_left := greatest(0,total_amount+coalesce(order_row.adjustment,0))-paid_amount;
  closes_order := paid_qty+selected_qty=total_qty;
  if part_amount<=0 or drinks_amount>part_amount then raise exception 'El importe del pago no es válido.'; end if;
  if part_amount>amount_left then raise exception 'El importe supera lo que falta por cobrar.'; end if;
  if closes_order is distinct from (part_amount=amount_left) then
    raise exception 'Los productos seleccionados y el saldo pendiente del pedido no coinciden. Revisa los pagos registrados.';
  end if;
  if p_method='efectivo' and (p_received is null or p_received<part_amount) then raise exception 'Efectivo insuficiente.'; end if;
  if p_method='transferencia' then
    perform public.check_receipt(p_receipt);
    receipt_path := p_receipt;
  end if;

  insert into public.order_payments(order_id,label,items,amount,method,receipt,created_by)
    values(order_row.id,label,part_items,part_amount,p_method,receipt_path,auth.uid());
  if part_amount>drinks_amount then
    insert into public.movements(business,amount,method,reason,order_id,actor,kind,receipt)
      values('palatto',part_amount-drinks_amount,p_method,'Cobro #'||order_row.number||' · '||label,order_row.id,auth.uid(),'cobro',receipt_path);
  end if;
  if drinks_amount>0 then
    insert into public.movements(business,amount,method,reason,order_id,actor,kind,receipt)
      values('carreta',drinks_amount,p_method,'Cobro #'||order_row.number||' · '||label,order_row.id,auth.uid(),'cobro',receipt_path);
  end if;
  update public.orders set paid=closes_order,status=case when closes_order then 'completado' else 'en_proceso' end,
    method=case when closes_order then p_method else method end,receipt=case when closes_order then receipt_path else receipt end,
    paid_at=case when closes_order then now() else paid_at end,split_payment=true,version=version+1 where id=order_row.id;
  insert into public.audits(order_id,actor,reason,before_data,after_data)
    values(order_row.id,auth.uid(),'Pago dividido: '||label,to_jsonb(order_row),jsonb_build_object(
      'label',label,'items',part_items,'amount',part_amount,'method',p_method,'paid',closes_order,
      'received',case when p_method='efectivo' then p_received end,
      'change',case when p_method='efectivo' then p_received-part_amount end
    ));
end $$;

create or replace function public.add_split_payment(
  p_id uuid, p_version integer, p_label text, p_items jsonb,
  p_method public.payment_method, p_received integer, p_receipt text default null
) returns void language sql security invoker set search_path = '' as $$
  select public.add_split_payment_by_service(p_id,p_version,p_label,p_items,p_method,p_received,p_receipt)
$$;

revoke all on function public.add_split_payment_by_service(uuid,integer,text,jsonb,public.payment_method,integer,text),
  public.add_split_payment(uuid,integer,text,jsonb,public.payment_method,integer,text) from public,anon,authenticated;
grant execute on function public.add_split_payment_by_service(uuid,integer,text,jsonb,public.payment_method,integer,text),
  public.add_split_payment(uuid,integer,text,jsonb,public.payment_method,integer,text) to authenticated;
notify pgrst,'reload schema';
commit;
