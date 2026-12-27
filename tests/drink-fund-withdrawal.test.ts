import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('Los fondos de Colas y Saldo extra conservan sus movimientos separados de Caja', async () => {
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
    const viewer = '10000000-0000-0000-0000-000000000002'
    const reference = '30000000-0000-0000-0000-000000000001'
    const other = '30000000-0000-0000-0000-000000000002'
    const extraReceipt = actor + '/extra-gasto.jpg'
    await db.query('insert into auth.users values ($1), ($2)', [actor, viewer])
    await db.query("insert into public.profiles(id,name,role) values ($1,'Administración','superadmin'), ($2,'Consulta','visualizador')", [actor, viewer])
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [actor])
    await db.query("insert into movements(business,amount,method,reason,actor,kind) values ('carreta',175,'efectivo','Colas del día',$1,'cobro'), ('palatto',1000,'efectivo','Fondo de caja',$1,'ingreso')", [actor])
    await db.query("insert into storage.objects(bucket_id,name) values ('receipts',$1)", [extraReceipt])
    await db.exec('set role authenticated')
    const cashBefore = (await db.query('select home_cash_balances() as balance')).rows
    const { rows: [{ counter: before }] } = await db.query<{ counter: { revision: number; cash: number; transfer: number; total: number } }>(
      'select update_drink_count(0,6000) as counter',
    )
    assert.equal(before.cash, 175)
    await assert.rejects(db.query('select withdraw_drink_funds($1,$2,6001)', [other, before.revision]), /supera el acumulado/)
    await assert.rejects(db.query('select withdraw_drink_funds($1,$2,0)', [other, before.revision]), /mayor a cero/)

    const sql = 'select withdraw_drink_funds($1,$2,2250) as counter'
    const { rows: [{ counter: after }] } = await db.query<{ counter: typeof before }>(sql, [reference, before.revision])
    assert.deepEqual(after, { ...before, total: 3750, revision: before.revision + 1 })
    assert.deepEqual((await db.query(sql, [reference, before.revision])).rows, [{ counter: after }])
    await assert.rejects(db.query(sql, [other, before.revision]), /acumulado cambió/)
    assert.deepEqual((await db.query('select amount::int, balance_after::int, actor from drink_fund_withdrawals')).rows, [
      { amount: 2250, balance_after: 3750, actor },
    ])
    assert.deepEqual((await db.query('select home_cash_balances() as balance')).rows, cashBefore)

    const mainMovements = (await db.query('select * from movements order by id')).rows
    const transfers = (await db.query('select * from account_transfers order by id')).rows
    const extra = 'select record_extra_cash($1,$2,$3,$4,$5) as fund'
    assert.deepEqual((await db.query("select balance, revision from extra_cash_balance")).rows, [{ balance: 0, revision: 0 }])
    assert.deepEqual((await db.query(extra, [reference, 0, 'ingreso', 1000, 'Fondo del local'])).rows, [{ fund: { balance: 1000, revision: 1 } }])
    assert.deepEqual((await db.query(extra, [reference, 0, 'ingreso', 1000, 'Fondo del local'])).rows, [{ fund: { balance: 1000, revision: 1 } }])
    await assert.rejects(db.query(extra, [other, 0, 'ajuste', 600, '']), /saldo extra cambió/)
    await assert.rejects(db.query(extra, [other, 1, 'retiro', 1001, '']), /supera el saldo/)
    assert.deepEqual((await db.query(extra, [other, 1, 'retiro', 400, 'Salida'])).rows, [{ fund: { balance: 600, revision: 2 } }])
    const expense = '30000000-0000-0000-0000-000000000004'
    const expenseSql = "select record_extra_cash($1,2,'gasto',150,'Insumos',$2) as fund"
    await assert.rejects(db.query(expenseSql, [expense, 'incorrecta.jpg']), /foto válida/)
    assert.deepEqual((await db.query(expenseSql, [expense, extraReceipt])).rows, [{ fund: { balance: 450, revision: 3 } }])
    assert.deepEqual((await db.query(expenseSql, [expense, extraReceipt])).rows, [{ fund: { balance: 450, revision: 3 } }])
    assert.deepEqual((await db.query("select receipt from extra_cash_movements where kind = 'gasto'")).rows, [{ receipt: extraReceipt }])
    const adjustment = '30000000-0000-0000-0000-000000000003'
    assert.deepEqual((await db.query(extra, [adjustment, 3, 'ajuste', 0, 'Ajuste de saldo'])).rows, [{ fund: { balance: 0, revision: 4 } }])
    assert.deepEqual((await db.query("select kind, amount, balance_after, actor from extra_cash_movements where movement_day = (clock_timestamp() at time zone 'America/Guayaquil')::date order by revision")).rows, [
      { kind: 'ingreso', amount: 1000, balance_after: 1000, actor },
      { kind: 'retiro', amount: -400, balance_after: 600, actor },
      { kind: 'gasto', amount: -150, balance_after: 450, actor },
      { kind: 'ajuste', amount: -450, balance_after: 0, actor },
    ])
    assert.deepEqual((await db.query('select home_cash_balances() as balance')).rows, cashBefore)
    assert.deepEqual((await db.query('select get_drink_count() as counter')).rows, [{ counter: after }])
    assert.deepEqual((await db.query('select * from movements order by id')).rows, mainMovements)
    assert.deepEqual((await db.query('select * from account_transfers order by id')).rows, transfers)
    await assert.rejects(db.query('update extra_cash_balance set balance=200'), /permission denied/)

    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [viewer])
    await assert.rejects(db.query(sql, [other, after.revision]), /No tienes permiso/)
    assert.deepEqual((await db.query('select id from drink_fund_withdrawals')).rows, [])
    assert.deepEqual((await db.query('select id from extra_cash_movements')).rows, [])
    assert.deepEqual((await db.query('select balance from extra_cash_balance')).rows, [])
    await assert.rejects(db.query(extra, [other, 4, 'ingreso', 100, '']), /No tienes permiso/)
  } finally {
    await db.close()
  }
})
