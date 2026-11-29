create or replace function public.list_pickup_additions() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',r.id,'orderId',o.id,'number',o.number,'name',p.name,'takeaway',r.takeaway,'quantity',r.quantity
  ) order by r.created_at), '[]'::jsonb)
  from public.pickup_additions r
  join public.orders o on o.id=r.order_id
  left join public.products p on p.id=r.product_id
  where public.current_app_role()='cocinero' and r.status='pending' and not o.paid and o.delivered_at is null
    and not exists(select 1 from public.order_payments where order_id=o.id)
$$;
