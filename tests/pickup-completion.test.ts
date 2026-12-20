import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('Finalización de pedidos para llevar según el enlace de WhatsApp', async t => {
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
    const cook = '10000000-0000-0000-0000-000000000002'
    const burger = '20000000-0000-0000-0000-000000000001'
    await db.query('insert into auth.users values ($1), ($2)', [actor, cook])
    await db.query("insert into profiles(id,name,role) values ($1,'Caja','superadmin'), ($2,'Cocina','cocinero')", [actor, cook])
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [actor])
    await db.exec('set role authenticated')
    await db.query("select save_product($1,'Hamburguesa',350,true,false)", [burger])
    const items = JSON.stringify([{ product_id: burger, quantity: 1, takeaway_quantity: 1 }])
    const scalar = async <T>(sql: string, args: unknown[] = []) => (await db.query<{ value: T }>(sql, args)).rows[0].value
    const create = () => scalar<string>("select create_order('Pedido','',$1::jsonb,true,10,false) as value", [items])
    const collect = (id: string, version: number, deliver = false) =>
      db.query('select collect_order($1,$2,350,0,350,null,350,$3)', [id, version, deliver])
    const flags = (id: string) => scalar<{ status: string; paid: boolean; delivered: boolean; version: number }>(
      "select jsonb_build_object('status',status,'paid',paid,'delivered',delivered_at is not null,'version',version) as value from orders where id=$1", [id],
    )
    async function endTime(id: string, runJob = false) {
      await db.exec('reset role')
      await db.query("update orders set ready_at=clock_timestamp()-interval '1 minute' where id=$1", [id])
      if (runJob) await db.query('select complete_elapsed_orders()')
      await db.exec('set role authenticated')
    }

    await t.test('Un enlace genérico no impide que una orden cobrada se finalice al llegar a cero', async () => {
      const id = await create()
      await db.query('select share_pickup_tracking($1)', [id])
      await collect(id, 1)
      assert.deepEqual(await flags(id), { status: 'en_proceso', paid: true, delivered: false, version: 2 })
      await endTime(id, true)
      assert.deepEqual(await flags(id), { status: 'completado', paid: true, delivered: true, version: 3 })
    })

    await t.test('Cobrar después del plazo finaliza en el momento sin WhatsApp', async () => {
      const id = await create()
      await endTime(id, true)
      assert.deepEqual(await flags(id), { status: 'en_proceso', paid: false, delivered: false, version: 1 })
      await collect(id, 1)
      assert.deepEqual(await flags(id), { status: 'completado', paid: true, delivered: true, version: 2 })
    })

    await t.test('WhatsApp conserva el pedido en preparación hasta marcar Listo, incluso sin PIN', async () => {
      const id = await create()
      const link = await scalar<{ token: string; code: null; requiresKitchenConfirmation: boolean }>(
        'select share_pickup_whatsapp($1) as value', [id],
      )
      assert.equal(link.code, null)
      assert.equal(link.requiresKitchenConfirmation, true)
      await endTime(id)
      await assert.rejects(collect(id, 2, true), /Marca el pedido como Listo/)
      assert.deepEqual(await flags(id), { status: 'en_proceso', paid: false, delivered: false, version: 2 })
      await collect(id, 2)
      await endTime(id, true)
      await assert.rejects(db.query('select deliver_order($1,3)', [id]), /Marca el pedido como Listo/)
      assert.deepEqual(await flags(id), { status: 'en_proceso', paid: true, delivered: false, version: 3 })
      const customerStatus = () => scalar<string>("select read_pickup_tracking($1)->>'status' as value", [link.token])
      assert.equal(await customerStatus(), 'preparing')

      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [cook])
      await db.query('select kitchen_advance_order($1,3)', [id])
      assert.equal(await customerStatus(), 'ready')
      assert.deepEqual(await flags(id), { status: 'completado', paid: true, delivered: false, version: 4 })
      assert.deepEqual((await db.query('select amount from movements where order_id=$1', [id])).rows, [{ amount: 350 }])
      await db.query('select deliver_order($1,4)', [id])
      assert.equal(await customerStatus(), 'delivered')
    })
  } finally {
    await db.close()
  }
})
