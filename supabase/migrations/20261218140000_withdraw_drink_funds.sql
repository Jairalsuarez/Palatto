begin;

create table public.drink_fund_withdrawals (
  id uuid primary key,
  amount bigint not null check (amount > 0),
  balance_after bigint not null check (balance_after >= 0),
  actor uuid not null references public.profiles,
  created_at timestamptz not null default clock_timestamp()
);

alter table public.drink_fund_withdrawals enable row level security;
revoke all on public.drink_fund_withdrawals from public, anon, authenticated;
grant select on public.drink_fund_withdrawals to authenticated;
create policy read_drink_fund_withdrawals on public.drink_fund_withdrawals for select to authenticated
  using (public.current_app_role() in ('superadmin', 'administrador', 'cocinero'));

create function public.withdraw_drink_funds(p_id uuid, p_revision integer, p_amount bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  counter public.drink_count;
  previous public.drink_fund_withdrawals;
begin
  if not coalesce(public.current_app_role() in ('superadmin', 'administrador', 'cocinero'), false) then
    raise exception 'No tienes permiso para retirar fondos de Colas.';
  end if;
  if p_id is null or p_amount is null or p_amount <= 0 then
    raise exception 'Indica un importe mayor a cero.';
  end if;

  perform pg_advisory_xact_lock(81001);
  select * into previous from public.drink_fund_withdrawals where id = p_id;
  if found then
    if previous.actor = auth.uid() and previous.amount = p_amount then
      return public.get_drink_count();
    end if;
    raise exception 'Esta referencia de retiro ya está en uso.';
  end if;
  select * into strict counter from public.drink_count where singleton for update;
  if p_revision is distinct from counter.revision then
    raise exception 'El acumulado cambió. Vuelve a abrir el retiro.';
  end if;
  if p_amount > counter.total then
    raise exception 'El importe supera el acumulado disponible de Colas.';
  end if;

  update public.drink_count set total = total - p_amount, revision = revision + 1
  where singleton returning * into counter;
  insert into public.drink_fund_withdrawals(id, amount, balance_after, actor)
  values (p_id, p_amount, counter.total, auth.uid());
  return public.get_drink_count();
end $$;

revoke all on function public.withdraw_drink_funds(uuid, integer, bigint) from public, anon, authenticated;
grant execute on function public.withdraw_drink_funds(uuid, integer, bigint) to authenticated;
notify pgrst, 'reload schema';
commit;
