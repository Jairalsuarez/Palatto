begin;
create table public.jair_holiday_coupons (
  activation_key uuid primary key,
  code text not null unique default ('NAV-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 20))),
  activated_at timestamptz not null default now(),
  redeemed_at timestamptz,
  customer_key text unique,
  project_key text unique,
  redeemed_by uuid,
  check (
    (redeemed_at is null and customer_key is null and project_key is null and redeemed_by is null)
    or (redeemed_at is not null and customer_key is not null and project_key is not null and redeemed_by is not null)
  )
);
alter table public.jair_holiday_coupons enable row level security;
revoke all on public.jair_holiday_coupons from public, anon, authenticated;

create function public.activate_jair_holiday_coupon(p_activation_key uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare coupon public.jair_holiday_coupons;
begin
  if p_activation_key is null then raise exception 'No se pudo identificar la activación.'; end if;
  insert into public.jair_holiday_coupons(activation_key) values(p_activation_key)
    on conflict (activation_key) do nothing;
  select * into coupon from public.jair_holiday_coupons where activation_key=p_activation_key;
  return jsonb_build_object('code',coupon.code,'expiresAt',coupon.activated_at+interval '15 days',
    'redeemed',coupon.redeemed_at is not null);
end $$;

create function public.redeem_jair_holiday_coupon(p_code text, p_customer text, p_project text) returns void
language plpgsql security definer set search_path = '' as $$
declare customer text := lower(trim(p_customer)); project text := lower(regexp_replace(trim(p_project), '\s+', ' ', 'g'));
begin
  if public.current_app_role() is distinct from 'superadmin' then raise exception 'No tienes permiso para canjear cupones.'; end if;
  if customer is null or length(customer) > 254 or customer !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
    or project is null or length(project) not between 3 and 80 then
    raise exception 'Escribe el correo del cliente y la referencia del proyecto.';
  end if;
  update public.jair_holiday_coupons
    set redeemed_at=now(),customer_key=customer,project_key=project,redeemed_by=auth.uid()
    where code=upper(trim(p_code)) and redeemed_at is null and activated_at+interval '15 days'>now();
  if not found then raise exception 'El cupón no existe, ya se usó o venció.'; end if;
exception when unique_violation then
  raise exception 'El cliente o el proyecto ya tiene un cupón canjeado.';
end $$;
revoke all on function public.activate_jair_holiday_coupon(uuid), public.redeem_jair_holiday_coupon(text,text,text) from public, anon, authenticated;
grant execute on function public.activate_jair_holiday_coupon(uuid) to anon, authenticated;
grant execute on function public.redeem_jair_holiday_coupon(text,text,text) to authenticated;
commit;
