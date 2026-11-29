begin;
create extension if not exists pg_cron;
alter table public.orders add column if not exists auto_ready_at timestamptz;
create index if not exists orders_pending_ready_at_idx on public.orders (ready_at)
  where status = 'en_proceso' and delivered_at is null and accepted_at is not null;

select cron.schedule('palatto-auto-ready-orders', '5 seconds', $job$
  update public.orders
  set status = 'completado', auto_ready_at = now(), version = version + 1
  where status = 'en_proceso' and delivered_at is null
    and accepted_at is not null and ready_at <= now()
$job$);
commit;
