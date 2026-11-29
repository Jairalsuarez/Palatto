create function public.merge_supplies(p_source uuid, p_target uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare source_row public.supplies; target_row public.supplies;
begin
  perform public.require_writer();
  if p_source is null or p_target is null or p_source=p_target then
    raise exception 'Elige dos insumos diferentes.';
  end if;
  perform pg_advisory_xact_lock(81002);
  select * into source_row from public.supplies where id=p_source for update;
  if not found then raise exception 'El insumo que quieres corregir ya no existe.'; end if;
  select * into target_row from public.supplies where id=p_target for update;
  if not found then raise exception 'El insumo de destino ya no existe.'; end if;
  if source_row.unit <> target_row.unit then
    raise exception 'Solo puedes unir insumos con la misma unidad de medida.';
  end if;
  update public.supply_purchases set supply_id=p_target where supply_id=p_source;
  update public.supply_movements set supply_id=p_target where supply_id=p_source;
  update public.supplies set stock=stock+source_row.stock, updated_at=now() where id=p_target;
  delete from public.supplies where id=p_source;
end $$;
revoke all on function public.merge_supplies(uuid,uuid) from public, anon, authenticated;
grant execute on function public.merge_supplies(uuid,uuid) to authenticated;
