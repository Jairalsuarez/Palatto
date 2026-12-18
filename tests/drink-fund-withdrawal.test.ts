import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('El retiro de Colas afecta únicamente su acumulado', async () => {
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
    await db.query('insert into auth.users values ($1), ($2)', [actor, viewer])
    await db.query("insert into public.profiles(id,name,role) values ($1,'Administración','superadmin'), ($2,'Consulta','visualizador')", [actor, viewer])
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [actor])
    await db.query("insert into movements(business,amount,method,reason,actor,kind) values ('carreta',175,'efectivo','Colas del día',$1,'cobro'), ('palatto',1000,'efectivo','Fondo de caja',$1,'ingreso')", [actor])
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

    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [viewer])
    await assert.rejects(db.query(sql, [other, after.revision]), /No tienes permiso/)
    assert.deepEqual((await db.query('select id from drink_fund_withdrawals')).rows, [])
  } finally {
    await db.close()
  }
})
