begin;

create table public.drink_count (
  singleton boolean primary key default true check (singleton),
  started_at timestamptz not null,
  reset_at timestamptz,
  base_cash bigint not null default 0,
  base_transfer bigint not null default 0,
  total bigint not null,
  last_added bigint,
  revision integer not null default 0
);

alter table public.drink_count enable row level security;
revoke all on public.drink_count from public, anon, authenticated;

-- Carry forward the amount already displayed in the former Colas balance.
do $$
declare
  cutoff timestamptz;
  legacy_value text;
  edited_at timestamptz;
  cash_only boolean;
  adjustment bigint := 0;
  existing_total bigint;
begin
  begin
    select value::timestamptz into cutoff from public.app_settings where key = 'drinks_reset_at';
  exception when invalid_datetime_format or datetime_field_overflow then
    cutoff := null;
  end;
  select value, updated_at into legacy_value, edited_at
  from public.app_settings where key = 'drinks_balance_offset';

  cash_only := coalesce(legacy_value like 'efectivo:%', false);
  legacy_value := regexp_replace(legacy_value, '^efectivo:', '');
  if legacy_value ~ '^-?[0-9]{1,15}$' then adjustment := legacy_value::bigint; end if;
  select coalesce(sum(amount), 0) into existing_total
  from public.movements
  where business = 'carreta' and (method = 'efectivo' or (not cash_only and created_at <= edited_at));

  insert into public.drink_count(started_at, reset_at, total)
  values (coalesce(cutoff, '2026-11-13T00:00:00-05:00'::timestamptz), cutoff, existing_total + adjustment);
end $$;

create function public.drink_count_snapshot(p_started_at timestamptz, p_reset_at timestamptz)
returns table (raw_cash bigint, raw_transfer bigint, correction_cash bigint, correction_transfer bigint)
language sql stable set search_path = '' as $$
  with entries as (
    select p.method, sum(
      (i->>'price')::bigint * (i->>'quantity')::bigint
      + coalesce((i->>'takeaway_fee')::bigint, 0) * coalesce((i->>'takeaway_quantity')::bigint, 0)
    ) as amount, false as correction
    from public.order_payments p
    cross join lateral jsonb_array_elements(p.items) i
    where p.created_at >= p_started_at
      and (i->>'business' = 'carreta' or coalesce((i->>'is_drink')::boolean, false))
    group by p.method
    union all
    select m.method, m.amount, false
    from public.movements m
    where m.business = 'carreta' and m.created_at >= p_started_at
      and (m.kind = 'cobro' or (m.kind = 'correccion' and m.order_id is null))
      and not exists (select 1 from public.order_payments p where p.order_id = m.order_id)
    union all
    select o.method,
      case when lines.has_food then least(lines.drinks, greatest(0, lines.subtotal + o.adjustment))
        else greatest(0, lines.subtotal + o.adjustment) end,
      false
    from public.orders o
    cross join lateral (
      select sum(i.amount) as subtotal,
        coalesce(sum(i.amount) filter (where i.business = 'carreta'), 0) as drinks,
        bool_or(i.business = 'palatto') as has_food
      from (
        select item->>'business' as business,
          (item->>'price')::bigint * (item->>'quantity')::bigint
          + coalesce((item->>'takeaway_fee')::bigint, 0) * coalesce((item->>'takeaway_quantity')::bigint, 0) as amount
        from jsonb_array_elements(o.items) item
      ) i
    ) lines
    where o.paid and o.method is not null and coalesce(o.paid_at, o.created_at) >= p_started_at
      and not exists (select 1 from public.order_payments p where p.order_id = o.id)
      and not exists (select 1 from public.movements m where m.order_id = o.id and m.business = 'carreta' and m.kind = 'cobro')
    union all
    select m.method, m.amount, true
    from public.movements m
    where m.business = 'carreta' and m.kind = 'correccion'
      and m.created_at >= coalesce(p_reset_at, p_started_at)
      and (m.reason like 'Corrección de medio #%' or m.reason like 'Seguimiento de Colas · Corrección de medio #%')
      and exists (
        select 1 from public.movements sale where sale.order_id = m.order_id
          and sale.business = 'carreta' and sale.kind = 'cobro'
          and sale.created_at >= coalesce(p_reset_at, p_started_at)
      )
  )
  select coalesce(sum(amount) filter (where method = 'efectivo' and not correction), 0)::bigint,
    coalesce(sum(amount) filter (where method = 'transferencia' and not correction), 0)::bigint,
    coalesce(sum(amount) filter (where method = 'efectivo' and correction), 0)::bigint,
    coalesce(sum(amount) filter (where method = 'transferencia' and correction), 0)::bigint
  from entries;
$$;

create function public.get_drink_count() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.current_app_role() is null then raise exception 'No tienes permiso para consultar Colas.'; end if;
  return (
    select jsonb_build_object(
      'cash', s.raw_cash - c.base_cash + s.correction_cash,
      'transfer', s.raw_transfer - c.base_transfer + s.correction_transfer,
      'total', c.total, 'last_added', c.last_added, 'reset_at', c.reset_at, 'revision', c.revision
    )
    from public.drink_count c
    cross join lateral public.drink_count_snapshot(c.started_at, c.reset_at) s
  );
end $$;

create function public.update_drink_count(p_revision integer, p_total bigint default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  counter public.drink_count;
  snapshot record;
  added bigint;
begin
  if not coalesce(public.current_app_role() in ('superadmin', 'administrador', 'cocinero'), false) then
    raise exception 'No tienes permiso para actualizar el conteo de Colas.';
  end if;
  if p_total is not null and p_total not between 0 and 100000000 then
    raise exception 'Indica un acumulado válido.';
  end if;

  perform pg_advisory_xact_lock(81001);
  select * into strict counter from public.drink_count where singleton for update;
  if p_revision is distinct from counter.revision then
    raise exception 'El conteo cambió. Vuelve a abrir la confirmación.';
  end if;
  if p_total is null then
    select * into snapshot from public.drink_count_snapshot(counter.started_at, counter.reset_at);
    added := snapshot.raw_cash - counter.base_cash + snapshot.raw_transfer - counter.base_transfer
      + snapshot.correction_cash + snapshot.correction_transfer;
    update public.drink_count set total = total + added, last_added = added,
      base_cash = snapshot.raw_cash, base_transfer = snapshot.raw_transfer,
      reset_at = clock_timestamp(), revision = revision + 1 where singleton;
  else
    update public.drink_count set total = p_total, revision = revision + 1 where singleton;
  end if;
  return public.get_drink_count();
end $$;

revoke all on function public.drink_count_snapshot(timestamptz,timestamptz), public.get_drink_count(),
  public.update_drink_count(integer,bigint) from public, anon, authenticated;
grant execute on function public.get_drink_count(), public.update_drink_count(integer,bigint) to authenticated;
notify pgrst, 'reload schema';
commit;
