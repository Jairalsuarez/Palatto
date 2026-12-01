begin;

create or replace function public.add_split_payment_by_service(
 p_id uuid,p_version integer,p_label text,p_items jsonb,p_method public.payment_method,p_received integer,p_receipt text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare o public.orders; v jsonb; item jsonb; label text; line_qty integer; assigned integer; available integer; part_amount integer:=0; amount_left integer;
  part_items jsonb:='[]'::jsonb; total_amount integer; paid_amount integer; new_paid boolean; line_amount integer; drinks_amount integer:=0; line_fee integer; line_take_qty integer; line_assigned_tq integer; take_available integer; serve_available integer; asked_qty integer:=0; assigned_qty integer; total_qty integer;
begin
  if coalesce(public.current_app_role() not in ('mesera','mesero','administrador','superadmin','cocinero'),true) then raise exception 'No tienes permiso para registrar pagos.'; end if;
  perform pg_advisory_xact_lock(81001);
  select * into o from public.orders where id=p_id for update;
  if not found or o.version<>p_version then raise exception 'El pedido cambió. Actualiza la pantalla e inténtalo de nuevo.'; end if;
  if o.paid then raise exception 'Este pedido ya está cobrado.'; end if;
  if p_method is null then raise exception 'Selecciona el método de pago.'; end if;
  label:=trim(coalesce(p_label,'')); if length(label) not between 1 and 60 then raise exception 'Escribe el nombre de la persona.'; end if;
  if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 then raise exception 'Elige al menos un producto para esta persona.'; end if;
  if jsonb_array_length(p_items)<>(select count(distinct value->>'product_id') from jsonb_array_elements(p_items)) then raise exception 'Producto duplicado en la división.'; end if;
  for v in select * from jsonb_array_elements(p_items) loop
    line_qty:=(v->>'quantity')::integer; if line_qty is null or line_qty not between 1 and 99 then raise exception 'Cantidad inválida.'; end if;
    select value into item from jsonb_array_elements(o.items) where value->>'product_id'=v->>'product_id';
    if item is null then raise exception 'Ese producto no está en el pedido.'; end if;
    select coalesce(sum((pl->>'quantity')::integer),0), coalesce(sum((pl->>'takeaway_quantity')::integer),0) into assigned, line_assigned_tq from public.order_payments op cross join lateral jsonb_array_elements(op.items) pl where op.order_id=o.id and pl->>'product_id'=v->>'product_id';
    available:=(item->>'quantity')::integer-assigned; if line_qty>available then raise exception 'Solo quedan % de %.',available,item->>'name'; end if;
    line_fee:=coalesce((item->>'takeaway_fee')::integer,0);
    take_available:=greatest(0,least(available,coalesce((item->>'takeaway_quantity')::integer,0)-line_assigned_tq));
    serve_available:=available-take_available;
    line_take_qty:=(v->>'takeaway_quantity')::integer;
    if line_take_qty is null or line_take_qty<0 or line_take_qty>line_qty
      or line_take_qty>take_available or line_qty-line_take_qty>serve_available then
      raise exception 'La cantidad para servir o para llevar supera lo que queda de %.',item->>'name';
    end if;
    line_amount:=(item->>'price')::integer*line_qty+line_fee*line_take_qty;
    part_amount:=part_amount+line_amount;
    if item->>'business'='carreta' or coalesce((item->>'is_drink')::boolean,false) then
      drinks_amount:=drinks_amount+line_amount;
    end if;
    asked_qty:=asked_qty+line_qty;
    part_items:=part_items||jsonb_build_array(jsonb_build_object('product_id',item->>'product_id','name',item->>'name','price',(item->>'price')::integer,
      'base_price',(item->>'price')::integer,'takeaway_fee',coalesce((item->>'takeaway_fee')::integer,0),
      'takeaway_quantity',line_take_qty,
      'is_drink',coalesce((item->>'is_drink')::boolean,false),'business',item->>'business','quantity',line_qty));
  end loop;
  select coalesce(sum((i->>'price')::integer*(i->>'quantity')::integer+coalesce((i->>'takeaway_fee')::integer,0)*coalesce((i->>'takeaway_quantity')::integer,0)),0),coalesce(sum((i->>'quantity')::integer),0)
    into total_amount,total_qty from jsonb_array_elements(o.items) i;
  select coalesce(sum(amount),0) into paid_amount from public.order_payments where order_id=o.id;
  select coalesce(sum((pl->>'quantity')::integer),0) into assigned_qty from public.order_payments op cross join lateral jsonb_array_elements(op.items) pl where op.order_id=o.id;
  amount_left:=total_amount-paid_amount;
  if part_amount>amount_left then raise exception 'El importe supera lo que falta por cobrar.'; end if;
  if assigned_qty+asked_qty>=total_qty then part_amount:=amount_left; end if;
  if part_amount<=0 then raise exception 'El importe del pago no es válido.'; end if;
  if p_method='efectivo' and (p_received is null or p_received<part_amount) then raise exception 'Efectivo insuficiente.'; end if;
  if p_method='transferencia' then perform public.check_receipt(p_receipt); end if;
  insert into public.order_payments(order_id,label,items,amount,method,receipt,created_by) values(o.id,label,part_items,part_amount,p_method,case when p_method='transferencia' then p_receipt end,auth.uid());
  if drinks_amount>part_amount then raise exception 'El pago no cubre el subtotal de bebidas.'; end if;
  if part_amount>drinks_amount then
    insert into public.movements(business,amount,method,reason,order_id,actor,kind,receipt)
    values('palatto',part_amount-drinks_amount,p_method,'Cobro #'||o.number||' · '||label,o.id,auth.uid(),'cobro',case when p_method='transferencia' then p_receipt end);
  end if;
  if drinks_amount>0 then
    insert into public.movements(business,amount,method,reason,order_id,actor,kind,receipt)
    values('carreta',drinks_amount,p_method,'Cobro #'||o.number||' · '||label,o.id,auth.uid(),'cobro',case when p_method='transferencia' then p_receipt end);
  end if;
  new_paid:=(paid_amount+part_amount)>=total_amount or not exists (
    select 1 from jsonb_array_elements(o.items) original
    where (original->>'quantity')::integer > coalesce((
      select sum((assigned_item->>'quantity')::integer)
      from public.order_payments prior
      cross join lateral jsonb_array_elements(prior.items) assigned_item
      where prior.order_id=o.id and assigned_item->>'product_id'=original->>'product_id'
    ),0)
  );
  if new_paid then part_amount:=part_amount+greatest(0,total_amount-(paid_amount+part_amount)); end if;
  update public.orders set paid=new_paid,status=case when new_paid then 'completado' else 'en_proceso' end,
    method=case when new_paid then p_method else method end,receipt=case when new_paid and p_method='transferencia' then p_receipt else receipt end,
    paid_at=case when new_paid then now() else paid_at end,split_payment=true,version=version+1 where id=o.id;
  insert into public.audits(order_id,actor,reason,before_data,after_data) values(o.id,auth.uid(),'Pago dividido: '||label,to_jsonb(o),jsonb_build_object('label',label,'items',part_items,'amount',part_amount,'method',p_method,'paid',new_paid));
end $$;

revoke all on function public.add_split_payment_by_service(uuid,integer,text,jsonb,public.payment_method,integer,text) from public,anon,authenticated;
grant execute on function public.add_split_payment_by_service(uuid,integer,text,jsonb,public.payment_method,integer,text) to authenticated;
notify pgrst,'reload schema';
commit;
