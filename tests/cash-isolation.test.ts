import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('Los registros de caja conservan la cuenta, el medio y el importe', async t => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon; create role authenticated; create schema auth; create schema storage;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
      $$;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text);
      create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;
      alter table storage.objects enable row level security;
      grant usage on schema auth,public,storage to authenticated;
      grant select,insert on storage.objects to authenticated;
      create publication supabase_realtime;
      create schema cron;
      create function cron.schedule(text,text,text) returns bigint language sql as $$select 1::bigint$$;
    `)
    const migrations = new URL('../supabase/migrations/', import.meta.url)
    for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
      // PGlite does not run the hosted cron worker. The ledger functions are unchanged.
      await db.exec(readFileSync(new URL(file, migrations), 'utf8').replace('create extension if not exists pg_cron;', ''))
    }

    const actor = '10000000-0000-0000-0000-000000000001'
    const food = '20000000-0000-0000-0000-000000000001'
    const drink = '20000000-0000-0000-0000-000000000002'
    const receipt = actor + '/deposito.jpg'
    await db.query('insert into auth.users values ($1)', [actor])
    await db.query("insert into public.profiles(id,name,role) values ($1,'Administración','superadmin')", [actor])
    await db.query("insert into storage.objects(bucket_id,name) values ('receipts',$1)", [receipt])
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [actor])
    await db.exec('set role authenticated')

    async function createOrder(items: { product_id: string; quantity: number; is_drink?: boolean }[]) {
      const { rows: [result] } = await db.query<{ id: string }>(
        "select create_order('Mesa','',$1::jsonb,false,10,false) as id", [JSON.stringify(items)],
      )
      return result.id
    }

    async function orderMovements(id: string) {
      return (await db.query(
        "select business,method,amount,reason like 'Seguimiento de Colas · %' as tracking from public.movements where order_id=$1 order by business::text,method::text",
        [id],
      )).rows
    }

    await t.test('El efectivo de Colas y las transferencias no cubren retiros de efectivo de Palatto', async () => {
      await db.query("select cash_movement('palatto',100,'efectivo','Fondo caja')")
      await db.query("select cash_movement('carreta',200,'efectivo','Fondo colas')")
      await db.query("select cash_movement('palatto',300,'transferencia','Fondo banco')")
      await assert.rejects(db.query("select cash_movement('palatto',-150,'efectivo','Retiro caja','retiro')"), /supera el saldo/)
      assert.deepEqual((await db.query(
        'select business,method,sum(amount)::int as balance from public.movements group by business,method order by business::text,method::text',
      )).rows, [
        { business: 'carreta', method: 'efectivo', balance: 200 },
        { business: 'palatto', method: 'efectivo', balance: 100 },
        { business: 'palatto', method: 'transferencia', balance: 300 },
      ])
    })

    await t.test('Un reintento con la misma referencia no duplica el gasto', async () => {
      const reference = '30000000-0000-0000-0000-000000000001'
      const sql = "select record_cash_movement($1,'palatto',$2,'efectivo','Gasto caja','gasto') as id"
      assert.deepEqual((await db.query(sql, [reference, -60])).rows, [{ id: reference }])
      assert.deepEqual((await db.query(sql, [reference, -60])).rows, [{ id: reference }])
      await assert.rejects(db.query(sql, [reference, -59]), /referencia de movimiento ya está en uso/)
      assert.deepEqual((await db.query(
        "select count(*)::int as n,sum(amount)::int as balance from public.movements where business='palatto' and method='efectivo'",
      )).rows, [{ n: 2, balance: 40 }])
    })

    await db.query("select save_product($1,'Hamburguesa',400,true,false)", [food])
    await db.query("select save_product($1,'Cola',75,true,true)", [drink])
    const menu = [{ product_id: food, quantity: 1 }, { product_id: drink, quantity: 1 }]

    await t.test('El cobro antiguo mantiene el precio de Colas al ajustar el total', async () => {
      const id = await createOrder(menu)
      await db.query("select pay_order($1,1,'efectivo',600,null,501)", [id])
      assert.deepEqual(await orderMovements(id), [
        { business: 'carreta', method: 'efectivo', amount: 75, tracking: true },
        { business: 'palatto', method: 'efectivo', amount: 501, tracking: false },
      ])
      assert.deepEqual((await db.query('select paid,status,adjustment,delivered_at from orders where id=$1', [id])).rows, [
        { paid: true, status: 'completado', adjustment: 26, delivered_at: null },
      ])
      assert.deepEqual((await db.query(
        "select (after_data->>'received')::int as received,(after_data->>'change')::int as change from audits where order_id=$1 and reason like 'Cobro:%'",
        [id],
      )).rows, [{ received: 600, change: 99 }])
      await assert.rejects(db.query("select pay_order($1,2,'efectivo',600,null,501)", [id]), /ya está cobrado/)
    })

    await t.test('El pago combinado ajustado conserva ambos medios de pago hasta el último centavo', async () => {
      const id = await createOrder(menu)
      await db.query('select collect_order($1,1,250,251,300,$2,501,false)', [id, receipt])
      assert.deepEqual(await orderMovements(id), [
        { business: 'carreta', method: 'efectivo', amount: 37, tracking: true },
        { business: 'carreta', method: 'transferencia', amount: 38, tracking: true },
        { business: 'palatto', method: 'efectivo', amount: 250, tracking: false },
        { business: 'palatto', method: 'transferencia', amount: 251, tracking: false },
      ])
      const drinksOnly = await createOrder([{ product_id: drink, quantity: 1 }])
      await db.query('select collect_order($1,1,40,51,100,$2,91,false)', [drinksOnly, receipt])
      assert.deepEqual(await orderMovements(drinksOnly), [
        { business: 'carreta', method: 'efectivo', amount: 40, tracking: true },
        { business: 'carreta', method: 'transferencia', amount: 51, tracking: true },
        { business: 'palatto', method: 'efectivo', amount: 40, tracking: false },
        { business: 'palatto', method: 'transferencia', amount: 51, tracking: false },
      ])
    })

    await t.test('Una clasificación enviada por el cliente no cambia la cuenta del producto', async () => {
      const stale = [
        { product_id: food, quantity: 1, is_drink: true },
        { product_id: drink, quantity: 1, is_drink: false },
      ]
      const id = await createOrder(stale)
      // The menu can change without reclassifying products that are already on an order.
      await db.query("select save_product($1,'Hamburguesa',400,true,true)", [food])
      await db.query("select edit_order($1,1,'Mesa','',$2::jsonb,false)", [id, JSON.stringify(stale)])
      await db.query("select pay_order($1,2,'efectivo',475)", [id])
      assert.deepEqual(await orderMovements(id), [
        { business: 'carreta', method: 'efectivo', amount: 75, tracking: true },
        { business: 'palatto', method: 'efectivo', amount: 475, tracking: false },
      ])
    })
  } finally {
    await db.close()
  }
})
