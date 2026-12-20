begin;

create or replace function public.finish_paid_table_order() returns trigger
language plpgsql set search_path = '' as $$
declare
  pickup boolean := public.order_has_pickup(new.takeaway, new.items);
  manual_pickup boolean := pickup and new.pickup_whatsapp_opened_at is not null;
  closing_on_payment boolean := pickup and not old.paid and new.paid and new.delivered_at is not null;
  reached_end boolean := new.prep_paused_at is null and (new.ready_at is null or new.ready_at <= clock_timestamp());
begin
  if closing_on_payment and old.prep_paused_at is not null then
    raise exception 'Resuelve primero la solicitud de cambios.';
  end if;
  -- The cashier may explicitly hand off a pickup while recording payment.
  if manual_pickup and not closing_on_payment and old.delivered_at is null and new.delivered_at is not null
    and (old.status <> 'completado' or old.auto_ready_at is not null) then
    raise exception 'Marca el pedido como Listo antes de entregarlo.';
  end if;
  if not old.paid and new.paid and old.status = 'en_proceso' and (new.delivered_at is null or not pickup) then
    new.status := old.status;
    new.delivered_at := null;
    if not manual_pickup and reached_end then
      new.status := 'completado';
      new.auto_ready_at := clock_timestamp();
    end if;
  end if;
  if new.paid and new.status = 'completado' and new.delivered_at is null and not manual_pickup then
    new.delivered_at := clock_timestamp();
  end if;
  return new;
end $$;

commit;
