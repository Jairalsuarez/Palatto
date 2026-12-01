begin;

create or replace function public.collect_order(
  p_id uuid,
  p_version integer,
  p_cash_amount integer,
  p_transfer_amount integer,
  p_cash_received integer,
  p_transfer_receipt text default null,
  p_total integer default null,
  p_deliver boolean default false
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  order_row public.orders;
  full_amount integer;
  food_subtotal integer;
  drinks_subtotal integer;
  final_amount integer := p_total;
  cash_amount integer := coalesce(p_cash_amount, 0);
  transfer_amount integer := coalesce(p_transfer_amount, 0);
  drinks_total integer;
  drinks_cash integer;
  drinks_transfer integer;
  reason text;
begin
  perform public.require_writer();
  perform pg_advisory_xact_lock(81001);
  select * into order_row from public.orders where id = p_id for update;
  if not found or order_row.version is distinct from p_version then
    raise exception 'El pedido cambió. Actualiza e inténtalo de nuevo.';
  end if;
  if order_row.paid then
    raise exception 'Este pedido ya está cobrado.';
  end if;
  if exists (select 1 from public.order_payments where order_id = p_id) then
    raise exception 'Este pedido tiene pagos divididos; cobra el resto desde Dividir cuenta.';
  end if;

  select coalesce(sum(line.amount), 0),
         coalesce(sum(line.amount) filter (where line.is_drink), 0)
    into full_amount, drinks_subtotal
    from (
      select (i->>'price')::integer * (i->>'quantity')::integer +
             coalesce((i->>'takeaway_fee')::integer, 0) * coalesce((i->>'takeaway_quantity')::integer, 0) as amount,
             (i->>'business' = 'carreta' or coalesce((i->>'is_drink')::boolean, false)) as is_drink
      from jsonb_array_elements(order_row.items) i
    ) line;
  food_subtotal := full_amount - drinks_subtotal;
  final_amount := coalesce(final_amount, full_amount);
  if final_amount not between 1 and 100000000 or cash_amount < 0 or transfer_amount < 0
    or cash_amount::bigint + transfer_amount <> final_amount then
    raise exception 'La suma de efectivo y transferencia debe coincidir con el total.';
  end if;
  if cash_amount > 0 and (p_cash_received is null or p_cash_received < cash_amount) then
    raise exception 'El efectivo recibido no cubre su parte.';
  end if;
  if transfer_amount > 0 then
    perform public.check_receipt(p_transfer_receipt);
  end if;
  if food_subtotal > 0 and final_amount < drinks_subtotal then
    raise exception 'El total no puede ser menor que el subtotal de bebidas.';
  end if;

  -- Palatto records every cent received. Colas gets an informational copy of
  -- the beverage subtotal, preserving the prior rounding by payment method.
  drinks_total := case when food_subtotal = 0 then final_amount else drinks_subtotal end;
  drinks_cash := cash_amount - round(cash_amount::numeric * (final_amount - drinks_total) / final_amount)::integer;
  drinks_transfer := drinks_total - drinks_cash;

  insert into public.movements(business, amount, method, reason, order_id, actor, kind, receipt)
  select entry.business::public.business, entry.amount, entry.method::public.payment_method,
         entry.prefix || 'Cobro de pedido #' || order_row.number, p_id, auth.uid(), 'cobro',
         case when entry.method = 'transferencia' then p_transfer_receipt end
  from (values
    ('palatto', cash_amount, 'efectivo', ''),
    ('palatto', transfer_amount, 'transferencia', ''),
    ('carreta', drinks_cash, 'efectivo', 'Seguimiento de Colas · '),
    ('carreta', drinks_transfer, 'transferencia', 'Seguimiento de Colas · ')
  ) entry(business, amount, method, prefix)
  where entry.amount > 0;

  reason := case when cash_amount > 0 and transfer_amount > 0 then 'efectivo + transferencia'
    when cash_amount > 0 then 'efectivo' else 'transferencia' end;
  update public.orders set
    paid = true,
    method = case when transfer_amount > 0 and cash_amount = 0
      then 'transferencia'::public.payment_method else 'efectivo'::public.payment_method end,
    mixed_payment = cash_amount > 0 and transfer_amount > 0,
    receipt = case when transfer_amount > 0 then p_transfer_receipt end,
    adjustment = final_amount - full_amount,
    paid_at = now(),
    delivered_at = case when p_deliver then now() else delivered_at end,
    status = case when p_deliver then 'completado' else status end,
    version = version + 1
  where id = p_id;
  insert into public.audits(order_id, actor, reason, before_data, after_data)
  values(p_id, auth.uid(), 'Cobro: ' || reason, to_jsonb(order_row), jsonb_build_object(
    'paid', true, 'total', final_amount, 'cash', cash_amount, 'transfer', transfer_amount,
    'received', case when cash_amount > 0 then p_cash_received end,
    'change', case when cash_amount > 0 then p_cash_received - cash_amount end,
    'delivered_at', case when p_deliver then now() end
  ));
end $$;

revoke all on function public.collect_order(uuid,integer,integer,integer,integer,text,integer,boolean) from public,anon;
grant execute on function public.collect_order(uuid,integer,integer,integer,integer,text,integer,boolean) to authenticated;

-- Older clients must no longer remove the Colas tally from actual cash.
do $$
begin
  if to_regprocedure('public.transfer_drinks_cash(integer,text)') is not null then
    revoke all on function public.transfer_drinks_cash(integer,text) from public,anon,authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';

commit;
