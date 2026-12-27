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
      create schema realtime;
      create table realtime.test_events(payload jsonb,event text,topic text,private boolean);
      create function realtime.send(jsonb,text,text,boolean) returns void language sql as $$
        insert into realtime.test_events values ($1,$2,$3,$4);
      $$;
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
    const scalar = async <T>(sql: string, args: unknown[] = []) => (await db.query<{ value: T }>(sql, args)).rows[0].value
    const create = (takeaway = true, quantity = 1, takeawayQuantity = takeaway ? quantity : 0) =>
      scalar<string>("select create_order('Pedido','',$1::jsonb,$2,10,false) as value",
        [JSON.stringify([{ product_id: burger, quantity, takeaway_quantity: takeawayQuantity }]), takeaway])
    const collect = (id: string, version: number, deliver = false, amount = 350) =>
      db.query('select collect_order($1,$2,$4,0,$4,null,$4,$3)', [id, version, deliver, amount])
    const flags = (id: string) => scalar<{ status: string; paid: boolean; delivered: boolean; version: number }>(
      "select jsonb_build_object('status',status,'paid',paid,'delivered',delivered_at is not null,'version',version) as value from orders where id=$1", [id],
    )
    const openedAt = (id: string) => scalar<string | null>('select pickup_whatsapp_opened_at::text as value from orders where id=$1', [id])
    async function endTime(id: string, runJob = false) {
      await db.exec('reset role')
      await db.query("update orders set ready_at=clock_timestamp()-interval '1 minute' where id=$1", [id])
      if (runJob) await db.query('select complete_elapsed_orders()')
      await db.exec('set role authenticated')
    }

    await t.test('Servir y cobrar antes de tiempo finaliza cuando vence el reloj', async () => {
      const id = await create(false)
      await collect(id, 1)
      assert.deepEqual(await flags(id), { status: 'en_proceso', paid: true, delivered: false, version: 2 })
      await endTime(id, true)
      assert.deepEqual(await flags(id), { status: 'completado', paid: true, delivered: true, version: 3 })
    })

    await t.test('Servir sin cobrar conserva el pedido para cobrar después del reloj', async () => {
      const id = await create(false)
      await endTime(id, true)
      assert.deepEqual(await flags(id), { status: 'completado', paid: false, delivered: false, version: 2 })
      await collect(id, 2)
      assert.deepEqual(await flags(id), { status: 'completado', paid: true, delivered: true, version: 3 })
    })

    await t.test('Listo para servir termina el reloj sin registrar un cobro', async () => {
      const id = await create(false)
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [cook])
      await db.query('select kitchen_advance_order($1,1)', [id])
      assert.deepEqual(await flags(id), { status: 'completado', paid: false, delivered: false, version: 2 })
      assert.deepEqual((await db.query('select amount from movements where order_id=$1', [id])).rows, [])
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [actor])
      await collect(id, 2)
      assert.deepEqual(await flags(id), { status: 'completado', paid: true, delivered: true, version: 3 })
    })

    await t.test('Un pedido mixto permite cobrar y entregar con una visita y el reloj corriendo', async () => {
      const id = await create(false, 4, 1)
      const link = await scalar<{ token: string }>('select share_pickup_whatsapp($1) as value', [id])
      await db.query('select open_whatsapp_pickup_tracking($1)', [link.token])
      await collect(id, 2, true, 1400)
      assert.deepEqual(await flags(id), { status: 'completado', paid: true, delivered: true, version: 3 })
      assert.deepEqual((await db.query('select amount from movements where order_id=$1', [id])).rows, [{ amount: 1400 }])
    })

    await t.test('Un retiro con enlace genérico queda listo al llegar a cero', async () => {
      const id = await create()
      const link = await scalar<{ token: string }>('select share_pickup_tracking($1) as value', [id])
      await db.query('select open_whatsapp_pickup_tracking($1)', [link.token])
      assert.equal(await openedAt(id), null)
      await collect(id, 1)
      assert.deepEqual(await flags(id), { status: 'en_proceso', paid: true, delivered: false, version: 2 })
      await endTime(id, true)
      assert.deepEqual(await flags(id), { status: 'completado', paid: true, delivered: false, version: 3 })
    })

    await t.test('El reloj marca listo un retiro sin WhatsApp ni pago', async () => {
      const id = await create()
      await endTime(id, true)
      assert.deepEqual(await flags(id), { status: 'completado', paid: false, delivered: false, version: 2 })
      await collect(id, 2)
      assert.deepEqual(await flags(id), { status: 'completado', paid: true, delivered: false, version: 3 })
    })

    await t.test('Compartir sin una visita no cambia la preparación automática', async () => {
      const id = await create()
      await db.query('select share_pickup_whatsapp($1)', [id])
      await collect(id, 2)
      assert.deepEqual(await flags(id), { status: 'en_proceso', paid: true, delivered: false, version: 3 })
      await endTime(id, true)
      assert.deepEqual(await flags(id), { status: 'completado', paid: true, delivered: false, version: 4 })
    })

    await t.test('Listo detiene el reloj de un pedido mixto y avisa al cliente sin darlo por entregado', async () => {
      const id = await create(false, 4, 1)
      const link = await scalar<{ token: string }>('select share_pickup_whatsapp($1) as value', [id])
      await collect(id, 2, false, 1400)
      const previousDeadline = await scalar<Date>('select ready_at as value from orders where id=$1', [id])
      await db.exec('reset role')
      await db.query('select register_pickup_push($1,$2,$3,$4)', [link.token, 'https://fcm.googleapis.com/fcm/send/manual-test', 'test', 'auth'])
      await db.exec('set role authenticated')
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [cook])
      await db.query('select kitchen_advance_order($1,3)', [id])
      assert.deepEqual(await flags(id), { status: 'completado', paid: true, delivered: false, version: 4 })
      assert.ok(await scalar<Date>('select ready_at as value from orders where id=$1', [id]) < previousDeadline)
      assert.equal(await scalar<string>("select read_pickup_tracking($1)->>'status' as value", [link.token]), 'ready')
      await assert.rejects(db.query('select kitchen_advance_order($1,4)', [id]), /no está en preparación/)
      await db.exec('reset role')
      assert.equal(await scalar<number>('select count(*)::integer as value from pickup_ready_notices where order_id=$1', [id]), 1)
      await db.exec('set role authenticated')
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [actor])
    })

    await t.test('Cobrar un retiro al vencer el tiempo lo marca listo antes del próximo ciclo', async () => {
      const id = await create()
      await db.query('select share_pickup_whatsapp($1)', [id])
      await endTime(id)
      await collect(id, 2)
      assert.deepEqual(await flags(id), { status: 'completado', paid: true, delivered: false, version: 3 })
    })

    await t.test('El cliente ve el retiro listo al vencer el reloj y se genera un único aviso push', async () => {
      const id = await create()
      const link = await scalar<{ token: string; code: null }>(
        'select share_pickup_whatsapp($1) as value', [id],
      )
      assert.equal(link.code, null)
      await db.query('select read_pickup_tracking($1)', [link.token])
      assert.equal(await openedAt(id), null)
      await db.exec('set role anon')
      await db.query('select open_whatsapp_pickup_tracking($1)', [link.token])
      const endpoint = 'https://fcm.googleapis.com/fcm/send/test-only'
      const register = (token: string, key: string) =>
        scalar<boolean>('select register_pickup_push($1,$2,$3,$4) as value', [token, endpoint, key, 'auth'])
      await assert.rejects(register(link.token, 'test'), /permission denied/)
      await db.exec('reset role')
      assert.equal(await register('99999999-9999-9999-9999-999999999999', 'test'), false)
      assert.equal(await register(link.token, 'first'), true)
      assert.equal(await register(link.token, 'updated'), true)
      assert.deepEqual((await db.query('select order_id,token,p256dh from pickup_push_subscriptions where order_id=$1', [id])).rows, [
        { order_id: id, token: link.token, p256dh: 'updated' },
      ])
      await db.exec('set role authenticated')
      const firstOpening = await openedAt(id)
      assert.ok(firstOpening)
      await db.query('select open_whatsapp_pickup_tracking($1)', [link.token])
      assert.equal(await openedAt(id), firstOpening)
      await collect(id, 2)
      await assert.rejects(db.query('select deliver_order($1,3)', [id]), /quede listo antes de entregarlo/)
      assert.deepEqual(await flags(id), { status: 'en_proceso', paid: true, delivered: false, version: 3 })
      const customerStatus = () => scalar<string>("select read_pickup_tracking($1)->>'status' as value", [link.token])
      assert.equal(await customerStatus(), 'preparing')

      await endTime(id, true)
      assert.equal(await customerStatus(), 'ready')
      assert.deepEqual(await flags(id), { status: 'completado', paid: true, delivered: false, version: 4 })
      await db.query('select resend_pickup_ready($1)', [id])
      const reminder = await scalar<string>("select read_pickup_tracking($1)->>'readyRemindedAt' as value", [link.token])
      assert.ok(reminder)
      await assert.rejects(db.query('select resend_pickup_ready($1)', [id]), /15 segundos/)
      await db.exec('reset role')
      await db.query('select complete_elapsed_orders()')
      const jobs = (await db.query<{ id: string }>('select id from pickup_ready_notices where order_id=$1', [id])).rows
      assert.equal(jobs.length, 1)
      const claim = () => scalar<string | null>('select claim_pickup_ready_notice($1) as value', [jobs[0].id])
      assert.equal(await claim(), id)
      assert.equal(await claim(), null)
      assert.deepEqual((await db.query('select event from realtime.test_events where topic=$1 order by event', ['pickup:' + link.token])).rows, [
        { event: 'pickup-ready' }, { event: 'ready-reminder' },
      ])
      await db.exec('set role authenticated')
      assert.deepEqual((await db.query('select amount from movements where order_id=$1', [id])).rows, [{ amount: 350 }])
      await db.query('select deliver_order($1,4)', [id])
      assert.equal(await customerStatus(), 'delivered')
      await db.exec('reset role')
      assert.equal(await register(link.token, 'after-delivery'), false)
    })
  } finally {
    await db.close()
  }
})
