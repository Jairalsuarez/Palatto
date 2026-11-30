begin;
create table public.account_transfers (
  id uuid primary key,
  source_account text not null check (source_account in ('efectivo', 'transferencia', 'ganancia')),
  target_account text not null check (target_account in ('efectivo', 'transferencia', 'ganancia')),
  amount integer not null check (amount between 1 and 100000000),
  actor uuid not null references public.profiles(id),
  debit_movement_id uuid references public.movements(id) on delete restrict,
  credit_movement_id uuid references public.movements(id) on delete restrict,
  created_at timestamptz not null default now(),
  check (source_account <> target_account)
);
create index account_transfers_gain_credit_idx on public.account_transfers (created_at desc) where target_account='ganancia';
create index account_transfers_gain_debit_idx on public.account_transfers (created_at desc) where source_account='ganancia';
alter table public.account_transfers enable row level security;
revoke all on public.account_transfers from public, anon, authenticated;
grant select on public.account_transfers to authenticated;
create policy read_account_transfers on public.account_transfers for select to authenticated
  using ((select public.current_app_role()) is not null);
alter publication supabase_realtime add table public.account_transfers;

create function public.move_palatto_funds(p_id uuid, p_from text, p_to text, p_amount integer) returns void
language plpgsql security definer set search_path = '' as $$
declare available bigint; previous public.account_transfers; debit_id uuid; credit_id uuid; label text;
begin
  if not public.can_manage_cash('palatto') then raise exception 'No puedes transferir entre estas cuentas.'; end if;
  if p_id is null or p_from is null or p_to is null or p_from=p_to
    or p_from not in ('efectivo','transferencia','ganancia') or p_to not in ('efectivo','transferencia','ganancia')
    or p_amount is null or p_amount not between 1 and 100000000 then
    raise exception 'Elige cuentas distintas y un importe válido.';
  end if;
  perform pg_advisory_xact_lock(81001);
  select * into previous from public.account_transfers where id=p_id;
  if found then
    if previous.actor=auth.uid() and previous.source_account=p_from and previous.target_account=p_to and previous.amount=p_amount then return; end if;
    raise exception 'Esta referencia de transferencia ya está en uso.';
  end if;

  if p_from='ganancia' then
    select coalesce(sum(case when target_account='ganancia' then amount else -amount end),0)
      into available from public.account_transfers where source_account='ganancia' or target_account='ganancia';
  else
    select coalesce(sum(amount),0) into available
      from public.movements where business='palatto' and method=p_from::public.payment_method;
  end if;
  if available < p_amount then raise exception 'La cuenta de origen no tiene saldo suficiente.'; end if;

  label := 'Traslado: ' || initcap(p_from) || ' a ' || case p_to when 'transferencia' then 'Transferencias' else initcap(p_to) end;
  if p_from <> 'ganancia' then
    insert into public.movements(business,amount,method,reason,actor,kind)
    values('palatto',-p_amount,p_from::public.payment_method,label,auth.uid(),'transferencia') returning id into debit_id;
  end if;
  if p_to <> 'ganancia' then
    insert into public.movements(business,amount,method,reason,actor,kind)
    values('palatto',p_amount,p_to::public.payment_method,label,auth.uid(),'transferencia') returning id into credit_id;
  end if;
  insert into public.account_transfers(id,source_account,target_account,amount,actor,debit_movement_id,credit_movement_id)
  values(p_id,p_from,p_to,p_amount,auth.uid(),debit_id,credit_id);
end $$;
revoke all on function public.move_palatto_funds(uuid,text,text,integer) from public, anon, authenticated;
grant execute on function public.move_palatto_funds(uuid,text,text,integer) to authenticated;
commit;
