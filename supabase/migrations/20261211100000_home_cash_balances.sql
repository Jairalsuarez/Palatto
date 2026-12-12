begin;

create function public.home_cash_balances() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'efectivo', coalesce(sum(m.amount) filter (where m.method = 'efectivo'), 0),
    'transferencia', coalesce(sum(m.amount) filter (where m.method = 'transferencia'), 0)
  )
  from public.movements m
  where m.business = 'palatto';
$$;

revoke all on function public.home_cash_balances() from public, anon, authenticated;
grant execute on function public.home_cash_balances() to authenticated;
notify pgrst, 'reload schema';
commit;
