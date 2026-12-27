import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('Editar movimientos manuales ajusta Caja y conserva el historial', async t => {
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
    const receipt = actor + '/deposito.jpg'
    await db.query('insert into auth.users values ($1)', [actor])
    await db.query("insert into public.profiles(id,name,role) values ($1,'Administración','superadmin')", [actor])
    await db.query("insert into storage.objects(bucket_id,name) values ('receipts',$1)", [receipt])
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [actor])
    await db.exec('set role authenticated')

    const expense = '30000000-0000-0000-0000-000000000001'
    const withdrawal = '30000000-0000-0000-0000-000000000002'
    const funding = '30000000-0000-0000-0000-000000000003'
    await db.query("select record_cash_movement($1,'palatto',10000,'efectivo','Fondo efectivo','ingreso')", [funding])
    await db.query("select cash_movement('palatto',8000,'transferencia','Fondo de banco')")
    await db.query("select cash_movement('carreta',5000,'efectivo','Fondo separado')")
    await db.query("select record_cash_movement($1,'palatto',-2500,'transferencia','Pago proveedor','gasto',$2)", [expense, receipt])
    const balances = async () => (await db.query<{ balances: { efectivo: number; transferencia: number } }>(
      'select home_cash_balances() as balances',
    )).rows[0].balances
    const original = (await db.query<{ created_at: Date }>('select created_at from movements where id=$1', [expense])).rows[0]
    const edit = 'select edit_cash_movement($1,$2,$3,$4,$5,$6,$7)'

    await t.test('Un gasto de $25 pasa de transferencia a efectivo una sola vez', async () => {
      assert.deepEqual(await balances(), { efectivo: 10000, transferencia: 5500 })
      const change = [expense, 1, -2500, 'efectivo', 'Pago proveedor corregido', 'gasto', receipt]
      await db.query(edit, change)
      await db.query(edit, change)
      assert.deepEqual(await balances(), { efectivo: 7500, transferencia: 8000 })
      assert.deepEqual((await db.query(
        'select id, created_at, version from movements where id=$1', [expense],
      )).rows, [{ id: expense, created_at: original.created_at, version: 2 }])
      assert.deepEqual((await db.query(
        "select version, before_data->>'method' as old_method, after_data->>'method' as new_method from cash_movement_edits where movement_id=$1", [expense],
      )).rows, [{ version: 2, old_method: 'transferencia', new_method: 'efectivo' }])
      await assert.rejects(db.query(edit, [expense, 1, -2600, 'efectivo', 'Pago proveedor', 'gasto', receipt]), /movimiento cambió/)
      assert.deepEqual((await db.query("select amount from movements where business='carreta'")).rows, [{ amount: 5000 }])
    })

    await t.test('Un retiro se corrige de tipo, importe y medio con comprobante', async () => {
      await db.query("select record_cash_movement($1,'palatto',-1000,'efectivo','Retiro de caja','retiro')", [withdrawal])
      await assert.rejects(db.query(edit, [withdrawal, 1, -1500, 'transferencia', 'Gasto corregido', 'gasto', null]), /Adjunta el comprobante/)
      await db.query(edit, [withdrawal, 1, -1500, 'transferencia', 'Gasto corregido', 'gasto', receipt])
      assert.deepEqual(await balances(), { efectivo: 7500, transferencia: 6500 })
      assert.deepEqual((await db.query('select amount, method, kind, receipt from movements where id=$1', [withdrawal])).rows, [
        { amount: -1500, method: 'transferencia', kind: 'gasto', receipt },
      ])
    })

    await t.test('Se puede editar un ingreso y Caja rechaza un saldo insuficiente', async () => {
      await assert.rejects(db.query(edit, [funding, 1, 1000, 'efectivo', 'Fondo corregido', 'ingreso', null]), /supera el saldo/)
      await db.query(edit, [funding, 1, 12000, 'efectivo', 'Fondo corregido', 'ingreso', null])
      assert.deepEqual(await balances(), { efectivo: 9500, transferencia: 6500 })
    })

    await t.test('Un gasto de $6,93 cambia de efectivo a transferencia sin exigir otro comprobante', async () => {
      const id = '30000000-0000-0000-0000-000000000004'
      await db.query("select record_cash_movement($1,'palatto',-693,'efectivo','Compras','gasto')", [id])
      assert.deepEqual(await balances(), { efectivo: 8807, transferencia: 6500 })
      const change = [id, 1, -693, 'transferencia', 'Compras', 'gasto', null]
      await db.query(edit, change)
      await db.query(edit, change)
      assert.deepEqual(await balances(), { efectivo: 9500, transferencia: 5807 })
      assert.deepEqual((await db.query('select method, amount, version from movements where id=$1', [id])).rows, [
        { method: 'transferencia', amount: -693, version: 2 },
      ])
    })
  } finally {
    await db.close()
  }
})
