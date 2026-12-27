begin;

create table public.extra_cash_balance (
  singleton boolean primary key default true check (singleton),
  balance integer not null default 0 check (balance between 0 and 100000000),
  revision integer not null default 0
);
insert into public.extra_cash_balance default values;

create table public.extra_cash_movements (
  id uuid primary key,
  revision integer not null unique,
  kind text not null check (kind in ('ingreso', 'retiro', 'ajuste')),
  amount integer not null check (amount <> 0),
  balance_after integer not null check (balance_after between 0 and 100000000),
  note text not null default '',
  actor uuid not null references public.profiles(id),
  created_at timestamptz not null default clock_timestamp(),
  movement_day date generated always as ((created_at at time zone 'America/Guayaquil')::date) stored
);
create index extra_cash_movements_day_idx on public.extra_cash_movements(movement_day, revision desc);
create index extra_cash_movements_kind_idx on public.extra_cash_movements(kind, revision desc);

alter table public.extra_cash_balance enable row level security;
alter table public.extra_cash_movements enable row level security;
revoke all on public.extra_cash_balance, public.extra_cash_movements from public, anon, authenticated;
grant select on public.extra_cash_balance, public.extra_cash_movements to authenticated;
create policy read_extra_cash_balance on public.extra_cash_balance for select to authenticated
  using (public.can_manage_cash('palatto'));
create policy read_extra_cash_movements on public.extra_cash_movements for select to authenticated
  using (public.can_manage_cash('palatto'));

create function public.record_extra_cash(
  p_id uuid, p_revision integer, p_kind text, p_amount integer, p_note text default ''
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  fund public.extra_cash_balance;
  previous public.extra_cash_movements;
  next_balance integer;
  clean_note text := trim(coalesce(p_note, ''));
begin
  if not public.can_manage_cash('palatto') then
    raise exception 'No tienes permiso para modificar el saldo extra.';
  end if;
  if p_id is null or p_kind is null or p_kind not in ('ingreso','retiro','ajuste')
     or p_amount is null or p_amount not between 0 and 100000000
     or (p_kind <> 'ajuste' and p_amount = 0) or length(clean_note) > 200 then
    raise exception 'Revisa el importe y la nota del movimiento.';
  end if;

  select * into strict fund from public.extra_cash_balance where singleton for update;
  select * into previous from public.extra_cash_movements where id = p_id;
  if found then
    if previous.actor = auth.uid() and previous.kind = p_kind and previous.note = clean_note
       and p_amount = (case when p_kind = 'ajuste' then previous.balance_after else abs(previous.amount) end) then
      return jsonb_build_object('balance', fund.balance, 'revision', fund.revision);
    end if;
    raise exception 'La referencia ya pertenece a otro movimiento.';
  end if;
  if p_revision is distinct from fund.revision then
    raise exception 'El saldo extra cambió. Cierra el formulario y vuelve a abrirlo.' using errcode = 'PT409';
  end if;
  next_balance := case p_kind
    when 'ingreso' then fund.balance + p_amount
    when 'retiro' then fund.balance - p_amount
    else p_amount end;
  if next_balance < 0 then raise exception 'El retiro supera el saldo extra disponible.'; end if;
  if next_balance > 100000000 then raise exception 'El importe supera el límite del saldo extra.'; end if;
  if next_balance = fund.balance then raise exception 'El saldo extra ya tiene ese valor.'; end if;

  insert into public.extra_cash_movements (id, revision, kind, amount, balance_after, note, actor)
  values (p_id, fund.revision + 1, p_kind, next_balance - fund.balance, next_balance, clean_note, auth.uid());
  update public.extra_cash_balance set balance = next_balance, revision = fund.revision + 1 where singleton;
  return jsonb_build_object('balance', next_balance, 'revision', fund.revision + 1);
end $$;
revoke all on function public.record_extra_cash(uuid, integer, text, integer, text) from public, anon, authenticated;
grant execute on function public.record_extra_cash(uuid, integer, text, integer, text) to authenticated;
notify pgrst, 'reload schema';
commit;
