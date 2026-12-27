import { ArrowDownLeft, ArrowUpRight, History, Pencil, WalletCards } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Modal } from './Modal'
import { dayKey, TZ } from './lib/analytics'
import { cents, displayNumericText, money } from './lib/domain'
import { supabase } from './lib/supabase'

type Kind = 'ingreso' | 'retiro' | 'ajuste'
type Balance = { balance: number; revision: number }
type Entry = { id: string; kind: Kind; amount: number; balance_after: number; note: string; created_at: string }

const labels: Record<Kind, string> = { ingreso: 'Ingreso', retiro: 'Retiro', ajuste: 'Ajuste' }
const titles: Record<Kind, string> = { ingreso: 'Ingresar al saldo extra', retiro: 'Retirar del saldo extra', ajuste: 'Ajustar saldo extra' }
const limit = 100_000_000
const pageSize = 30
const dateLabel = new Intl.DateTimeFormat('es-EC', { dateStyle: 'medium', timeStyle: 'short', timeZone: TZ })

export function ExtraCash() {
  const [fund, setFund] = useState<Balance | null>(null)
  const [failed, setFailed] = useState(false)
  const [form, setForm] = useState<{ kind: Kind; fund: Balance } | null>(null)
  const [history, setHistory] = useState<number | null>(null)
  const [notice, setNotice] = useState('')

  const receiveBalance = useCallback((value: Balance) => {
    setFund(current => current && current.revision > value.revision ? current : value)
    setFailed(false)
  }, [])

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      if (!supabase) throw new Error()
      const query = supabase.from('extra_cash_balance').select('balance,revision')
      const { data, error } = await (signal ? query.abortSignal(signal) : query).single()
      if (error || !data) throw error
      if (!signal?.aborted) receiveBalance(data)
    } catch {
      if (!signal?.aborted) setFailed(true)
    }
  }, [receiveBalance])

  useEffect(() => {
    const controller = new AbortController()
    const refresh = () => { void load(controller.signal) }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      controller.abort()
      window.removeEventListener('focus', refresh)
    }
  }, [load])

  function open(kind: Kind) {
    if (!fund || failed) return
    setNotice('')
    setForm({ kind, fund })
  }

  return <section className="extra-cash" aria-labelledby="extra-cash-title">
    <header>
      <div><h2 id="extra-cash-title">Saldo extra</h2><p>Fondo independiente del local</p></div>
      <WalletCards size={24} aria-hidden="true"/>
    </header>
    {fund ? <strong className="extra-cash-balance">{money(fund.balance)}</strong>
      : !failed && <p role="status">Cargando saldo…</p>}
    {failed && <p role="alert">No se pudo actualizar el saldo. <button type="button" className="link-button" onClick={() => void load()}>Reintentar</button></p>}
    {notice && <p role="status">{notice}</p>}
    <div className="extra-cash-actions">
      <button type="button" className="btn btn-ghost btn-sm" disabled={!fund || failed} onClick={() => open('ingreso')}><ArrowDownLeft size={16} aria-hidden="true"/>Ingresar</button>
      <button type="button" className="btn btn-ghost btn-sm" disabled={!fund?.balance || failed} onClick={() => open('retiro')}><ArrowUpRight size={16} aria-hidden="true"/>Retirar</button>
      <button type="button" className="btn btn-ghost btn-sm" disabled={!fund || failed} onClick={() => open('ajuste')}><Pencil size={16} aria-hidden="true"/>Ajustar saldo</button>
      <button type="button" className="btn btn-ghost btn-sm" disabled={!fund || failed} onClick={() => { if (fund) setHistory(fund.revision) }}><History size={16} aria-hidden="true"/>Movimientos</button>
    </div>
    {form && <ExtraCashForm {...form} close={() => setForm(null)} reload={() => void load()} saved={value => {
      receiveBalance(value)
      setNotice(form.kind === 'ajuste' ? 'Saldo ajustado.' : form.kind === 'ingreso' ? 'Ingreso registrado.' : 'Retiro registrado.')
      setForm(null)
    }}/>}
    {history !== null && <ExtraCashHistory revision={history} close={() => setHistory(null)}/>}
  </section>
}

function ExtraCashForm({ kind, fund, close, saved, reload }: {
  kind: Kind; fund: Balance; close: () => void; saved: (fund: Balance) => void; reload: () => void
}) {
  const editing = kind === 'ajuste'
  const [input, setInput] = useState(editing ? (fund.balance / 100).toFixed(2) : '')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [stale, setStale] = useState(false)
  const [error, setError] = useState('')
  const references = useRef(new Map<string, string>())
  const amount = input.trim() ? cents(input) : NaN
  const maximum = kind === 'retiro' ? fund.balance : kind === 'ingreso' ? limit - fund.balance : limit
  const valid = Number.isSafeInteger(amount) && amount >= (editing ? 0 : 1) && amount <= maximum
    && (!editing || amount !== fund.balance)
  return <Modal title={titles[kind]} close={() => { if (!busy) close() }}>
    <form className="form-stack" onSubmit={async event => {
      event.preventDefault()
      if (!valid || busy || stale) return
      setBusy(true)
      setError('')
      const key = JSON.stringify([amount, note.trim()])
      const reference = references.current.get(key) ?? crypto.randomUUID()
      references.current.set(key, reference)
      try {
        if (!supabase) throw new Error('No se pudo conectar.')
        const result = await supabase.rpc('record_extra_cash', {
          p_id: reference, p_revision: fund.revision, p_kind: kind, p_amount: amount, p_note: note.trim(),
        })
        if (result.error) {
          if (result.error.code === 'PT409') { setStale(true); reload() }
          throw result.error
        }
        saved(result.data)
      } catch (cause) {
        setError(cause && typeof cause === 'object' && 'message' in cause ? String(cause.message) : 'No se pudo guardar.')
      } finally {
        setBusy(false)
      }
    }}>
      <p>Saldo disponible <strong>{money(fund.balance)}</strong></p>
      <label>{editing ? 'Nuevo saldo ($)' : 'Importe ($)'}<input type="number" inputMode="decimal" min={editing ? '0' : '0.01'}
        max={maximum / 100} step="0.01" required value={input} disabled={busy || stale} onChange={event => setInput(event.target.value)}/></label>
      <label>Nota (opcional)<input maxLength={200} value={note} disabled={busy || stale} onChange={event => setNote(event.target.value)}/></label>
      {editing && valid && <p>El ajuste registrará una {amount > fund.balance ? 'entrada' : 'salida'} de <strong>{money(Math.abs(amount - fund.balance))}</strong>.</p>}
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <button className="btn btn-primary btn-block" disabled={!valid || busy || stale}>{busy ? 'Guardando…' : 'Registrar movimiento'}</button>
    </form>
  </Modal>
}

function ExtraCashHistory({ revision, close }: { revision: number; close: () => void }) {
  const [kind, setKind] = useState<Kind | ''>('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [page, setPage] = useState(0)
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<{ key: string; entries: Entry[] | null }>()
  const key = JSON.stringify([kind, start, end, page, retry])
  const current = result?.key === key ? result : undefined
  const validDates = !start || !end || start <= end
  const today = dayKey(new Date())

  useEffect(() => {
    if (!validDates) return
    const controller = new AbortController()
    async function load() {
      try {
        if (!supabase) throw new Error()
        let query = supabase.from('extra_cash_movements').select('id,kind,amount,balance_after,note,created_at').lte('revision', revision)
        if (kind) query = query.eq('kind', kind)
        if (start) query = query.gte('movement_day', start)
        if (end) query = query.lte('movement_day', end)
        const { data, error } = await query.order('revision', { ascending: false })
          .range(page * pageSize, (page + 1) * pageSize).abortSignal(controller.signal)
        if (error) throw error
        if (!controller.signal.aborted) setResult({ key, entries: data as Entry[] })
      } catch {
        if (!controller.signal.aborted) setResult({ key, entries: null })
      }
    }
    void load()
    return () => controller.abort()
  }, [kind, start, end, page, revision, key, validDates])

  return <Modal title="Movimientos del saldo extra" close={close} page>
    <div className="form-stack">
      <label>Tipo de movimiento<select value={kind} onChange={event => { setKind(event.target.value as Kind | ''); setPage(0) }}>
        <option value="">Todos</option>
        <option value="ingreso">Ingresos</option><option value="retiro">Retiros</option><option value="ajuste">Ajustes</option>
      </select></label>
      <div className="movement-date-fields">
        <label>Desde<input type="date" max={end || today} value={start} onChange={event => { setStart(event.target.value); setPage(0) }}/></label>
        <label>Hasta<input type="date" min={start || undefined} max={today} value={end} onChange={event => { setEnd(event.target.value); setPage(0) }}/></label>
      </div>
      {(kind || start || end) && <button type="button" className="link-button" onClick={() => { setKind(''); setStart(''); setEnd(''); setPage(0) }}>Limpiar filtros</button>}
      {!validDates ? <p className="alert alert-error" role="alert">La fecha final debe ser igual o posterior a la inicial.</p>
        : !current ? <p role="status">Cargando movimientos…</p>
        : !current.entries ? <p role="alert">No se pudo cargar el historial. <button type="button" className="link-button" onClick={() => setRetry(value => value + 1)}>Reintentar</button></p>
        : !current.entries.length ? <p>No hay movimientos para estos filtros.</p>
        : <ul className="extra-cash-history">
            {current.entries.slice(0, pageSize).map(entry => <li key={entry.id} data-flow={entry.amount > 0 ? 'in' : 'out'}>
              <div><strong>{labels[entry.kind]}</strong>{entry.note && <span>{entry.note}</span>}<time dateTime={entry.created_at}>{displayNumericText(dateLabel.format(new Date(entry.created_at)))}</time></div>
              <div><strong>{entry.amount > 0 ? '+' : ''}{money(entry.amount)}</strong><small>Saldo {money(entry.balance_after)}</small></div>
            </li>)}
          </ul>}
      {(page > 0 || (current?.entries?.length ?? 0) > pageSize) && <footer className="extra-cash-pagination">
        <button type="button" className="btn btn-ghost btn-sm" disabled={page === 0} onClick={() => setPage(value => value - 1)}>Anterior</button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={(current?.entries?.length ?? 0) <= pageSize} onClick={() => setPage(value => value + 1)}>Siguiente</button>
      </footer>}
    </div>
  </Modal>
}
