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

    async function finishPickupClock() {
      await db.exec('reset role')
      try {
        await db.query("update orders set ready_at = now() - interval '1 second' where id=$1", [id])
        await db.query('select complete_elapsed_orders()')
      } finally {
        await db.exec('set role authenticated')
      }
    }

    await t.test('Reabrir y editar un pedido mixto conserva efectivo, transferencia y comprobante', async () => {
      await assert.rejects(db.query('select reopen_order($1,3,5)', [id]), /Solo se pueden reabrir pedidos finalizados/)
      await finishPickupClock()
      await db.query('select deliver_order($1,4)', [id])
      const financialState = async () => ({
        order: (await db.query('select paid,paid_at,method,receipt,mixed_payment,split_payment from orders where id=$1', [id])).rows,
        movements: (await db.query('select * from movements where order_id=$1 order by id', [id])).rows,
        payments: (await db.query('select * from order_payments where order_id=$1 order by id', [id])).rows,
      })
      const before = await financialState()
      const { rows: [{ order }] } = await db.query<{ order: {
        status: string; paid: boolean; delivered_at: string | null; accepted_at: string;
        ready_at: string; reopened_at: string; version: number
      } }>('select reopen_order($1,5,5) as "order"', [id])

      assert.equal(order.status, 'en_proceso')
      assert.equal(order.paid, true)
      assert.equal(order.delivered_at, null)
      assert.equal(order.version, 6)
      assert.equal(order.reopened_at, order.accepted_at)
      assert.equal(Date.parse(order.ready_at) - Date.parse(order.accepted_at), 5 * 60_000)
      assert.deepEqual(await financialState(), before)
      await assert.rejects(db.query('select reopen_order($1,5,5)', [id]), /El pedido cambió/)
      await assert.rejects(db.query('select reopen_order($1,6,5)', [id]), /Solo se pueden reabrir pedidos finalizados/)

      const amended = JSON.stringify([{ product_id: burger, quantity: 3, takeaway_quantity: 1 }])
      await assert.rejects(db.query(
        "select correct_completed_order($1,6,'Mesa','',$2::jsonb,'Ajustar productos',801,'efectivo',null)", [id, amended],
      ), /importe cobrado se conserva/)
      await db.query(
        "select correct_completed_order($1,6,'Mesa','Sin salsa',$2::jsonb,'Ajustar productos',800)", [id, amended],
      )
      assert.deepEqual(await financialState(), before)
      assert.deepEqual((await db.query(
        "select status,notes,adjustment,version from orders where id=$1", [id],
      )).rows, [{ status: 'en_proceso', notes: 'Sin salsa', adjustment: -275, version: 7 }])
      assert.deepEqual((await db.query(
        "select actor from audits where order_id=$1 and reason='Pedido reabierto'", [id],
      )).rows, [{ actor }])
      await finishPickupClock()
      await db.query('select deliver_order($1,8)', [id])
      assert.deepEqual(await financialState(), before)
    })

    await t.test('Eliminar una cuenta mixta reabierta revierte cada medio y conserva su historial', async () => {
      await db.query('select reopen_order($1,9,5)', [id])
      await db.query("select delete_order($1,10,'Cancelar el pedido mixto')", [id])
      const { rows } = await db.query(
        "select m.business,m.method,m.amount from movements m join deleted_orders d on d.id=m.deleted_order_id where d.order_id=$1 and m.kind='correccion' order by m.business::text,m.method::text", [id],
      )
      assert.deepEqual(rows, [
        { business: 'carreta', method: 'efectivo', amount: -75 },
        { business: 'palatto', method: 'efectivo', amount: -450 },
        { business: 'palatto', method: 'transferencia', amount: -350 },
      ])
      assert.deepEqual((await db.query(
        "select jsonb_array_length(payment_history->'payments') as payments, total from deleted_orders where order_id=$1", [id],
      )).rows, [{ payments: 2, total: 800 }])
      assert.deepEqual((await db.query(
        'select coalesce(sum(m.amount),0)::int as net from movements m join deleted_orders d on d.id=m.deleted_order_id where d.order_id=$1 group by m.business,m.method', [id],
      )).rows, [{ net: 0 }, { net: 0 }, { net: 0 }])
    })

    await t.test('La eliminación directa usa el medio corregido que figura en Caja', async () => {
      const { rows: [{ id: correctedId }] } = await db.query<{ id: string }>(
        "select create_order('Mesa','',$1::jsonb,false,10,false) as id", [remainingBurger],
      )
      await db.query('select collect_order($1,1,350,0,350,null,350,true)', [correctedId])
      await db.query("select correct_order_payment_method($1,2,'transferencia',$2)", [correctedId, receipt])
      await db.query("select delete_order($1,3,'Anular cobro corregido')", [correctedId])
      assert.deepEqual((await db.query(
        "select m.amount,m.method from movements m join deleted_orders d on d.id=m.deleted_order_id where d.order_id=$1 and m.reason like 'Anulación de cobro #%'",
        [correctedId],
      )).rows, [{ amount: -350, method: 'transferencia' }])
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

    await t.test('Un pedido agotado se encola detrás de los activos solo por las unidades nuevas', async () => {
      const three = JSON.stringify([{ product_id: burger, quantity: 3, takeaway_quantity: 3 }])
      const four = JSON.stringify([{ product_id: burger, quantity: 4, takeaway_quantity: 4 }])
      const { rows: [{ id: finished }] } = await db.query<{ id: string }>(
        "select create_order('Pedido','',$1::jsonb,true,10,false) as id", [three],
      )
      await db.query('select collect_order($1,1,1125,0,1125,null,1125,false)', [finished])
      await db.exec('reset role')
      await db.query("update orders set ready_at=clock_timestamp()-interval '1 minute' where id=$1", [finished])
      await db.exec('set role authenticated')
      const { rows: [{ id: ahead }] } = await db.query<{ id: string }>(
        "select create_order('Pedido','',$1::jsonb,false,15,false) as id", [remainingBurger],
      )

      const { rows: [{ edited: fourItems }] } = await db.query<{ edited: {
        status: string; paid: boolean; prep_minutes: number; accepted_at: string; ready_at: string;
        reopened_at: string; items: { quantity: number }[]; version: number
      } }>("select save_order_edit($1,2,'Pedido','',$2::jsonb,true,null,1125,'Agregar una hamburguesa') as edited", [finished, four])
      const aheadTime = (await db.query<{ ready_at: Date }>('select ready_at from orders where id=$1', [ahead])).rows[0].ready_at
      assert.equal(fourItems.status, 'en_proceso')
      assert.equal(fourItems.paid, true)
      assert.equal(fourItems.items[0].quantity, 4)
      assert.equal(fourItems.prep_minutes, 10)
      assert.equal(Date.parse(fourItems.accepted_at), aheadTime.getTime())
      assert.equal(Date.parse(fourItems.ready_at) - Date.parse(fourItems.accepted_at), 600_000)
      assert.deepEqual((await db.query('select amount from movements where order_id=$1', [finished])).rows, [{ amount: 1125 }])

      const { rows: extended } = await db.query<{ id: string }>('select id from extend_kitchen_queue($1,$2,5)', [finished, fourItems.version])
      assert.deepEqual(extended.map(row => row.id), [finished])
      assert.equal((await db.query<{ ready_at: Date }>('select ready_at from orders where id=$1', [ahead])).rows[0].ready_at.getTime(), aheadTime.getTime())
    })

    await t.test('Cambiar notas o agregar bebidas no reinicia un pedido que ya terminó', async () => {
      const { rows: [{ id: done }] } = await db.query<{ id: string }>(
        "select create_order('Pedido','',$1::jsonb,true,10,false) as id", [remainingBurger],
      )
      await db.exec('reset role')
      await db.query("update orders set status='completado',ready_at=clock_timestamp()-interval '1 minute' where id=$1", [done])
      await db.exec('set role authenticated')
      const itemsWithDrink = JSON.stringify([{ product_id: burger, quantity: 1 }, { product_id: drink, quantity: 1 }])
      const { rows: [{ edited }] } = await db.query<{ edited: { status: string; reopened_at: string | null; notes: string } }>(
        "select save_order_edit($1,1,'Pedido','Sin salsa',$2::jsonb,false,10) as edited", [done, itemsWithDrink],
      )
      assert.equal(edited.notes, 'Sin salsa')
      assert.equal(edited.status, 'completado')
      assert.equal(edited.reopened_at, null)
    })

    await t.test('Agregar comida mientras corre el contador conserva su hora de inicio y suma minutos', async () => {
      const three = JSON.stringify([{ product_id: burger, quantity: 3 }])
      const four = JSON.stringify([{ product_id: burger, quantity: 4 }])
      const { rows: [{ id: running }] } = await db.query<{ id: string }>(
        "select create_order('Pedido','',$1::jsonb,false,20,false) as id", [three],
      )
      const timer = async () => (await db.query<{ accepted_at: Date; ready_at: Date; reopened_at: Date | null; version: number }>(
        'select accepted_at,ready_at,reopened_at,version from orders where id=$1', [running],
      )).rows[0]
      const before = await timer()
      await db.query("select save_order_edit($1,1,'Pedido','Sin salsa',$2::jsonb,false,10)", [running, four])
      const after = await timer()
      assert.equal(after.ready_at.getTime() - before.ready_at.getTime(), 600_000)
      assert.deepEqual(after.accepted_at, before.accepted_at)
      assert.equal(after.reopened_at, null)
      assert.equal(after.version, 2)

      const withDrink = JSON.stringify([{ product_id: burger, quantity: 4 }, { product_id: drink, quantity: 1 }])
      await db.query("select save_order_edit($1,2,'Pedido','Sin salsa',$2::jsonb,false,10)", [running, withDrink])
      assert.deepEqual((await timer()).ready_at, after.ready_at)
    })

    await t.test('Extender un pedido cobrado en preparación conserva lo registrado en Caja', async () => {
      const { rows: [{ id: running }] } = await db.query<{ id: string }>(
        "select create_order('Pedido','',$1::jsonb,false,20,false) as id", [remainingBurger],
      )
      await db.query('select collect_order($1,1,350,0,350,null,350,false)', [running])
      const timestamp = async () => (await db.query<{ ready_at: Date }>('select ready_at from orders where id=$1', [running])).rows[0].ready_at.getTime()
      const before = await timestamp()
      const two = JSON.stringify([{ product_id: burger, quantity: 2 }])
      await assert.rejects(db.query(
        "select save_order_edit($1,2,'Pedido','',$2::jsonb,false,10,700,'Agregar comida','efectivo')", [running, two],
      ), /importe cobrado se conserva/)
      await db.query("select save_order_edit($1,2,'Pedido','',$2::jsonb,false,null,350,'Agregar comida')", [running, two])
      assert.equal(await timestamp() - before, 600_000)
      assert.deepEqual((await db.query('select amount,method from movements where order_id=$1', [running])).rows, [
        { amount: 350, method: 'efectivo' },
      ])
    })

    await t.test('Cambiar entre servir y llevar registra solo el recargo en Caja', async () => {
      const { rows: [{ id: order }] } = await db.query<{ id: string }>(
        "select create_order('Pedido','',$1::jsonb,false,20,false) as id", [remainingBurger],
      )
      await db.query('select collect_order($1,1,300,0,300,null,300,false)', [order])
      const takeaway = JSON.stringify([{ product_id: burger, quantity: 1, takeaway_quantity: 1 }])
      const change = (version: number, items: string, amount: number, method: string | null) =>
        db.query("select save_order_edit($1,$2,'Pedido','',$3::jsonb,false,null,$4,'Cambio de modalidad',$5)", [order, version, items, amount, method])
      await assert.rejects(change(2, takeaway, 300, null), /debe incluir la diferencia del recargo/)
      await assert.rejects(change(2, takeaway, 325, null), /Confirma el medio/)
      await change(2, takeaway, 325, 'efectivo')
      await assert.rejects(change(2, takeaway, 325, 'efectivo'), /pedido cambió/)
      assert.deepEqual((await db.query("select takeaway, adjustment from orders where id=$1", [order])).rows, [
        { takeaway: true, adjustment: -50 },
      ])
      assert.deepEqual((await db.query('select amount from movements where order_id=$1 order by amount', [order])).rows, [
        { amount: 25 }, { amount: 300 },
      ])
      await change(3, remainingBurger, 300, 'efectivo')
      assert.deepEqual((await db.query('select amount from movements where order_id=$1 order by amount', [order])).rows, [
        { amount: -25 }, { amount: 25 }, { amount: 300 },
      ])
      assert.deepEqual((await db.query("select takeaway, adjustment from orders where id=$1", [order])).rows, [
        { takeaway: false, adjustment: -50 },
      ])
    })
  } finally {
    await db.close()
  }
})
