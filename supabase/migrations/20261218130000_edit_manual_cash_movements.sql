begin;

alter table public.movements add column version integer not null default 1;

create table public.cash_movement_edits (
  movement_id uuid not null references public.movements,
  version integer not null,
  edited_by uuid not null references public.profiles,
  edited_at timestamptz not null default clock_timestamp(),
  before_data jsonb not null,
  after_data jsonb not null,
  primary key (movement_id, version)
);
alter table public.cash_movement_edits enable row level security;
revoke all on public.cash_movement_edits from public, anon, authenticated;
grant select on public.cash_movement_edits to authenticated;
create policy read_cash_movement_edits on public.cash_movement_edits for select to authenticated using (
  exists (select 1 from public.movements m where m.id = movement_id and public.can_manage_cash(m.business))
);

create function public.edit_cash_movement(p_id uuid, p_version integer, p_amount integer,
  p_method public.payment_method, p_reason text, p_kind text, p_receipt text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  original public.movements;
  updated public.movements;
  change record;
  balance bigint;
  new_reason text := trim(p_reason);
begin
  if not coalesce(public.can_manage_cash('palatto'), false)
     and not coalesce(public.can_manage_cash('carreta'), false) then
    raise exception 'No tienes permiso para editar movimientos de Caja.';
  end if;
  if p_kind is null or p_kind not in ('ingreso','gasto','retiro') or p_method is null then
    raise exception 'Selecciona un tipo de movimiento y un medio de pago.';
  end if;
  if new_reason is null or length(new_reason) not between 3 and 450 then
    raise exception 'Escribe un motivo válido para el movimiento.';
  end if;
  if p_amount is null or p_amount = 0 or abs(p_amount::bigint) > 100000000
     or (p_kind = 'ingreso') <> (p_amount > 0) then
    raise exception 'El importe no es válido para el tipo de movimiento.';
  end if;

  perform pg_advisory_xact_lock(81001);
  select * into original from public.movements where id = p_id for update;
  if not found then raise exception 'El movimiento ya no existe.'; end if;
  if not coalesce(public.can_manage_cash(original.business), false) then
    raise exception 'No tienes permiso para editar movimientos de esta caja.';
  end if;
  if original.kind not in ('ingreso','gasto','retiro') or original.order_id is not null
     or original.transfer_id is not null or original.deleted_order_id is not null
     or (original.kind = 'ingreso') <> (original.amount > 0)
     or exists (select 1 from public.supply_purchases p where p.ledger_movement_id = original.id) then
    raise exception 'Este movimiento se gestiona desde la operación que lo originó.';
  end if;

  if original.amount = p_amount and original.method = p_method and original.reason = new_reason
     and original.kind = p_kind and original.receipt is not distinct from p_receipt then
    return to_jsonb(original);
  end if;
  if original.version is distinct from p_version then
    raise exception 'El movimiento cambió. Vuelve a abrirlo antes de guardar.';
  end if;
  if p_method = 'transferencia' and original.method <> p_method
     and (p_receipt is null or p_receipt is not distinct from original.receipt) then
    raise exception 'Adjunta el comprobante de la transferencia.';
  end if;
  if p_method = 'transferencia' and original.method = p_method and original.receipt is not null and p_receipt is null then
    raise exception 'Conserva el comprobante o adjunta uno nuevo.';
  end if;
  if p_receipt is not null and p_receipt is distinct from original.receipt then
    perform public.check_receipt(p_receipt);
  end if;

  for change in
    select entry.method, sum(entry.amount) as delta
    from (values (original.method, -original.amount::bigint), (p_method, p_amount::bigint)) entry(method, amount)
    group by entry.method having sum(entry.amount) < 0
  loop
    select coalesce(sum(m.amount), 0) into balance from public.movements m
    where m.business = original.business and m.method = change.method;
    if balance + change.delta < 0 then
      raise exception 'El cambio supera el saldo disponible en %.',
        case when change.method = 'efectivo' then 'efectivo' else 'transferencia' end;
    end if;
  end loop;

  update public.movements set amount = p_amount, method = p_method, reason = new_reason,
    kind = p_kind, receipt = p_receipt, version = version + 1
  where id = p_id returning * into updated;
  insert into public.cash_movement_edits(movement_id, version, edited_by, before_data, after_data)
  values (updated.id, updated.version, auth.uid(), to_jsonb(original), to_jsonb(updated));
  return to_jsonb(updated);
end $$;

revoke all on function public.edit_cash_movement(uuid, integer, integer, public.payment_method, text, text, text) from public, anon, authenticated;
grant execute on function public.edit_cash_movement(uuid, integer, integer, public.payment_method, text, text, text) to authenticated;
notify pgrst, 'reload schema';
commit;
