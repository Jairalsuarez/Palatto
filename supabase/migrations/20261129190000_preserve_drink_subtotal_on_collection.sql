create or replace function public.collect_order(
  p_id uuid,p_version integer,p_cash_amount integer,p_transfer_amount integer,p_cash_received integer,
  p_transfer_receipt text default null,p_total integer default null,p_deliver boolean default false
) returns void language plpgsql security definer set search_path = '' as $$
declare o public.orders; full_amount integer; final_amount integer; cash_amount integer; transfer_amount integer;
  palatto_total integer; full_palatto integer; palatto_cash integer; palatto_transfer integer; b public.business;
  allocated integer; reason text;
begin
  perform public.require_writer();
  perform pg_advisory_xact_lock(81001);
  select * into o from public.orders where id=p_id for update;
  if not found or o.version<>p_version then raise exception 'El pedido cambió. Actualiza e inténtalo de nuevo.'; end if;
  if o.paid then raise exception 'Este pedido ya está cobrado.'; end if;
  if exists(select 1 from public.order_payments where order_id=p_id) then raise exception 'Este pedido tiene pagos divididos; cobra el resto desde Dividir cuenta.'; end if;
  select coalesce(sum((i->>'price')::integer*(i->>'quantity')::integer+coalesce((i->>'takeaway_fee')::integer,0)*coalesce((i->>'takeaway_quantity')::integer,0)),0),
         coalesce(sum(case when i->>'business'='palatto' then (i->>'price')::integer*(i->>'quantity')::integer+coalesce((i->>'takeaway_fee')::integer,0)*coalesce((i->>'takeaway_quantity')::integer,0) else 0 end),0)
    into full_amount,full_palatto from jsonb_array_elements(o.items) i;
  final_amount:=coalesce(p_total,full_amount); cash_amount:=coalesce(p_cash_amount,0); transfer_amount:=coalesce(p_transfer_amount,0);
  if final_amount<=0 or final_amount>100000000 or cash_amount<0 or transfer_amount<0 or cash_amount+transfer_amount<>final_amount then raise exception 'La suma de efectivo y transferencia debe coincidir con el total.'; end if;
  if cash_amount>0 and (p_cash_received is null or p_cash_received<cash_amount) then raise exception 'El efectivo recibido no cubre su parte.'; end if;
  if transfer_amount>0 then perform public.check_receipt(p_transfer_receipt); end if;
  if p_deliver and o.items is not null and exists(select 1 from jsonb_array_elements(o.items) i where coalesce((i->>'is_drink')::boolean,false)=false and i->>'business'<>'carreta') and o.status<>'completado' then
    raise exception 'Marca el pedido como listo antes de entregarlo.';
  end if;
  -- Keep drink prices intact on mixed orders and apply the adjustment to Palatto.
  if full_palatto > 0 and final_amount < full_amount - full_palatto then
    raise exception 'El total no puede ser menor que el subtotal de bebidas.';
  end if;
  palatto_total := case when full_palatto = 0 then 0 else final_amount - (full_amount - full_palatto) end;
  palatto_cash:=case when final_amount=0 then 0 else round(cash_amount::numeric*palatto_total/final_amount)::integer end;
  palatto_transfer:=palatto_total-palatto_cash;
  for b in select distinct (i->>'business')::public.business from jsonb_array_elements(o.items) i loop
    allocated:=case when b='palatto' then palatto_cash else cash_amount-palatto_cash end;
    if allocated>0 then insert into public.movements(business,amount,method,reason,order_id,shift_id,actor,kind)
      values(b,allocated,'efectivo','Cobro de pedido #'||o.number,p_id,null,auth.uid(),'cobro'); end if;
    allocated:=case when b='palatto' then palatto_transfer else transfer_amount-palatto_transfer end;
    if allocated>0 then insert into public.movements(business,amount,method,reason,order_id,shift_id,actor,kind,receipt)
      values(b,allocated,'transferencia','Cobro de pedido #'||o.number,p_id,null,auth.uid(),'cobro',p_transfer_receipt); end if;
  end loop;
  reason:=case when cash_amount>0 and transfer_amount>0 then 'efectivo + transferencia' when cash_amount>0 then 'efectivo' else 'transferencia' end;
  update public.orders set paid=true,method=case when transfer_amount>0 and cash_amount=0 then 'transferencia'::public.payment_method else 'efectivo'::public.payment_method end,
    mixed_payment=(cash_amount>0 and transfer_amount>0),receipt=case when transfer_amount>0 then p_transfer_receipt else null end,
    adjustment=final_amount-full_amount,paid_at=now(),delivered_at=case when p_deliver then now() else delivered_at end,
    status=case when p_deliver then 'completado'::text else status end,version=version+1 where id=p_id;
  insert into public.audits(order_id,actor,reason,before_data,after_data) values(p_id,auth.uid(),'Cobro: '||reason,to_jsonb(o),jsonb_build_object('paid',true,'total',final_amount,'cash',cash_amount,'transfer',transfer_amount,'delivered_at',case when p_deliver then now() else null end));
end $$;

revoke all on function public.collect_order(uuid,integer,integer,integer,integer,text,integer,boolean) from public,anon;
grant execute on function public.collect_order(uuid,integer,integer,integer,integer,text,integer,boolean) to authenticated;
