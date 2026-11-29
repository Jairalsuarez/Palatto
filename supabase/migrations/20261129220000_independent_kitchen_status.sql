-- Preparation and payment are independent. orders_status_check still validates the status values.
alter table public.orders drop constraint if exists orders_status_matches_payment;
