import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('Las cuentas divididas conservan el cobro y el seguimiento de Colas incluso al reabrir', async t => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create schema storage;
      create schema cron;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text);
      create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;
      create function cron.schedule(text,text,text) returns bigint language sql as $$select 1::bigint$$;
      alter table storage.objects enable row level security;
      grant usage on schema auth,public,storage to authenticated;
      grant select,insert on storage.objects to authenticated;
      create publication supabase_realtime;
    `)
    const dir = new URL('../supabase/migrations/', import.meta.url)
    for (const file of readdirSync(dir).filter(name => name.endsWith('.sql')).sort()) {
      // PGlite can validate the payment logic without running scheduled tasks.
      await db.exec(readFileSync(new URL(file, dir), 'utf8').replace('create extension if not exists pg_cron;', ''))
    }

    const actor = '00000000-0000-0000-0000-000000000001'
    const burger = '10000000-0000-0000-0000-000000000001'
    const drink = '10000000-0000-0000-0000-000000000002'
    const receipt = actor + '/transferencia.jpg'
    await db.query('insert into auth.users values($1)', [actor])
    await db.query("insert into profiles(id,name,role) values($1,'Prueba','superadmin')", [actor])
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [actor])
    await db.exec('set role authenticated')
    await db.query("select save_product($1,'Hamburguesa',350,true,false,null,25)", [burger])
    await db.query("select save_product($1,'Cola',75,true,true)", [drink])
    await db.query("insert into storage.objects(bucket_id,name) values('receipts',$1)", [receipt])

    const { rows: [{ id }] } = await db.query<{ id: string }>(
      "select create_order('Mesa','',$1::jsonb,false,10,false) as id",
      [JSON.stringify([{ product_id: burger, quantity: 2, takeaway_quantity: 1 }, { product_id: drink, quantity: 1 }])],
    )
    const legacyItems = JSON.stringify([{ product_id: burger, quantity: 1 }, { product_id: drink, quantity: 1 }])
    await assert.rejects(db.query("select add_split_payment($1,1,'Ana',$2::jsonb,'efectivo',425)", [id, legacyItems]), /Efectivo insuficiente/)
    await db.query("select add_split_payment($1,1,'Ana',$2::jsonb,'efectivo',500)", [id, legacyItems])
    await assert.rejects(db.query("select add_split_payment($1,1,'Ana',$2::jsonb,'efectivo',500)", [id, legacyItems]), /pedido cambió/)

    const remainingBurger = JSON.stringify([{ product_id: burger, quantity: 1, takeaway_quantity: 0 }])
    await db.query("select add_split_payment_by_service($1,2,'Luis',$2::jsonb,'transferencia',0,$3)", [id, remainingBurger, receipt])
    assert.deepEqual((await db.query("select business,method,amount,receipt from movements where order_id=$1 order by business::text,method::text", [id])).rows, [
      { business: 'carreta', method: 'efectivo', amount: 75, receipt: null },
      { business: 'palatto', method: 'efectivo', amount: 450, receipt: null },
      { business: 'palatto', method: 'transferencia', amount: 350, receipt },
    ])
    assert.match((await db.query<{ reason: string }>("select reason from movements where order_id=$1 and business='carreta'", [id])).rows[0].reason, /^Seguimiento de Colas · /)
    assert.deepEqual((await db.query("select label,amount,(items->0->>'takeaway_quantity')::int as takeaway from order_payments where order_id=$1 order by label", [id])).rows, [
      { label: 'Ana', amount: 450, takeaway: 1 },
      { label: 'Luis', amount: 350, takeaway: 0 },
    ])
    assert.deepEqual((await db.query("select (after_data->>'received')::int as received,(after_data->>'change')::int as change from audits where order_id=$1 and reason='Pago dividido: Ana'", [id])).rows, [
      { received: 500, change: 50 },
    ])
    assert.deepEqual((await db.query('select paid,version from orders where id=$1', [id])).rows, [{ paid: true, version: 3 }])

    await t.test('Reabrir y editar un pedido mixto conserva efectivo, transferencia y comprobante', async () => {
      await assert.rejects(db.query('select reopen_order($1,3,5)', [id]), /Solo se pueden reabrir pedidos finalizados/)
      await db.query('select deliver_order($1,3)', [id])
      const financialState = async () => ({
        order: (await db.query('select paid,paid_at,method,receipt,mixed_payment,split_payment from orders where id=$1', [id])).rows,
        movements: (await db.query('select * from movements where order_id=$1 order by id', [id])).rows,
        payments: (await db.query('select * from order_payments where order_id=$1 order by id', [id])).rows,
      })
      const before = await financialState()
      const { rows: [{ order }] } = await db.query<{ order: {
        status: string; paid: boolean; delivered_at: string | null; accepted_at: string;
        ready_at: string; reopened_at: string; version: number
      } }>('select reopen_order($1,4,5) as "order"', [id])

      assert.equal(order.status, 'en_proceso')
      assert.equal(order.paid, true)
      assert.equal(order.delivered_at, null)
      assert.equal(order.version, 5)
      assert.equal(order.reopened_at, order.accepted_at)
      assert.equal(Date.parse(order.ready_at) - Date.parse(order.accepted_at), 5 * 60_000)
      assert.deepEqual(await financialState(), before)
      await assert.rejects(db.query('select reopen_order($1,4,5)', [id]), /El pedido cambió/)
      await assert.rejects(db.query('select reopen_order($1,5,5)', [id]), /Solo se pueden reabrir pedidos finalizados/)

      const amended = JSON.stringify([{ product_id: burger, quantity: 3, takeaway_quantity: 1 }])
      await assert.rejects(db.query(
        "select correct_completed_order($1,5,'Mesa','',$2::jsonb,'Ajustar productos',801,'efectivo',null)", [id, amended],
      ), /importe cobrado se conserva/)
      await db.query(
        "select correct_completed_order($1,5,'Mesa','Sin salsa',$2::jsonb,'Ajustar productos',800)", [id, amended],
      )
      assert.deepEqual(await financialState(), before)
      assert.deepEqual((await db.query(
        "select status,notes,adjustment,version from orders where id=$1", [id],
      )).rows, [{ status: 'en_proceso', notes: 'Sin salsa', adjustment: -275, version: 6 }])
      assert.deepEqual((await db.query(
        "select actor from audits where order_id=$1 and reason='Pedido reabierto'", [id],
      )).rows, [{ actor }])
      await db.query('select deliver_order($1,6)', [id])
      assert.deepEqual(await financialState(), before)
    })

    const { rows: [{ id: drinksOnlyId }] } = await db.query<{ id: string }>(
      "select create_order('Solo bebida','',$1::jsonb,false,10,false) as id",
      [JSON.stringify([{ product_id: drink, quantity: 1 }])],
    )
    await db.query("select add_split_payment_by_service($1,1,'Luis',$2::jsonb,'transferencia',0,$3)", [
      drinksOnlyId, JSON.stringify([{ product_id: drink, quantity: 1 }]), receipt,
    ])
    assert.deepEqual((await db.query(
      'select business,method,amount,receipt from movements where order_id=$1 order by business::text', [drinksOnlyId],
    )).rows, [
      { business: 'carreta', method: 'transferencia', amount: 75, receipt },
      { business: 'palatto', method: 'transferencia', amount: 75, receipt },
    ])

    const { rows: [{ id: inconsistentId }] } = await db.query<{ id: string }>(
      "select create_order('Mesa con pago anterior','',$1::jsonb,false,10,false) as id",
      [JSON.stringify([{ product_id: burger, quantity: 2, takeaway_quantity: 0 }])],
    )
    await db.query("select add_split_payment_by_service($1,1,'Ana',$2::jsonb,'efectivo',350)", [inconsistentId, remainingBurger])
    await db.exec('reset role')
    await db.query('update order_payments set amount=amount-25 where order_id=$1', [inconsistentId])
    await db.exec('set role authenticated')
    await assert.rejects(
      db.query("select add_split_payment_by_service($1,2,'Luis',$2::jsonb,'efectivo',375)", [inconsistentId, remainingBurger]),
      /saldo pendiente del pedido no coinciden/,
    )
    assert.deepEqual((await db.query('select paid,version from orders where id=$1', [inconsistentId])).rows, [{ paid: false, version: 2 }])
    assert.deepEqual((await db.query('select amount from movements where order_id=$1', [inconsistentId])).rows, [{ amount: 350 }])
  } finally {
    await db.close()
  }
})
