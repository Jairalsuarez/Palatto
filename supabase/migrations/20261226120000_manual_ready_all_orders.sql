begin;

create or replace function public.kitchen_advance_order(p_id uuid, p_version integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  kitchen_order public.orders;
  finished_at timestamptz;
begin
  if public.current_app_role() is distinct from 'cocinero' then
    raise exception 'Solo cocina puede finalizar pedidos.';
  end if;
  perform pg_advisory_xact_lock(81003);
  select * into kitchen_order from public.orders where id = p_id for update;
  if not found or kitchen_order.version is distinct from p_version then
    raise exception 'El pedido cambió. Actualiza e inténtalo de nuevo.';
  end if;
  if kitchen_order.status <> 'en_proceso' or kitchen_order.delivered_at is not null or kitchen_order.prep_paused_at is not null then
    raise exception 'Este pedido no está en preparación.';
  end if;

  finished_at := clock_timestamp();
  update public.orders set status = 'completado', ready_at = finished_at, auto_ready_at = null, version = version + 1
  where id = p_id;
  insert into public.audits(order_id, actor, reason, before_data, after_data)
  values(p_id, auth.uid(), 'Preparación finalizada', to_jsonb(kitchen_order),
    jsonb_build_object('status', 'completado', 'ready_at', finished_at));
end $$;

commit;
