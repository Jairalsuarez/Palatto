import { useCallback, useEffect, useRef, useState } from 'react'
import { Modal } from './Modal'
import { cents, money } from './lib/domain'
import { supabase } from './lib/supabase'

export type ExtraBalance = { balance: number; revision: number }
export type ExtraMovementKind = 'ingreso' | 'retiro' | 'gasto' | 'ajuste'
export type ExtraMovement = {
  id: string; revision: number; kind: ExtraMovementKind; amount: number; balance_after: number;
  note: string; actor: string; created_at: string; receipt: string | null
}
export type SaveExtraCash = (id: string, revision: number, kind: ExtraMovementKind, amount: number, note: string, receipt?: string | null) => Promise<void>

const limit = 100_000_000
const pageSize = 500
const noMovements: ExtraMovement[] = []

export function useExtraCash(enabled: boolean, showMovements: boolean, start: string | null, end: string | null) {
  const [fund, setFund] = useState<ExtraBalance | null>(null)
  const [balanceFailed, setBalanceFailed] = useState(false)
  const [list, setList] = useState<{ key: string; rows: ExtraMovement[] | null }>()
  const revision = fund?.revision
  const key = JSON.stringify([start, end, revision])
  const current = list?.key === key ? list : undefined

  const receive = useCallback((value: ExtraBalance) => {
    setFund(previous => previous && previous.revision > value.revision ? previous : value)
    setBalanceFailed(false)
  }, [])
  const [refresh, setRefresh] = useState(0)
  const reload = useCallback(() => setRefresh(value => value + 1), [])

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    async function load() {
      try {
        if (!supabase) throw new Error()
        const { data, error } = await supabase.from('extra_cash_balance').select('balance,revision').abortSignal(controller.signal).single()
        if (error || !data) throw error
        if (!controller.signal.aborted) receive(data)
      } catch {
        if (!controller.signal.aborted) setBalanceFailed(true)
      }
    }
    const onFocus = () => { void load() }
    onFocus()
    window.addEventListener('focus', onFocus)
    return () => {
      controller.abort()
      window.removeEventListener('focus', onFocus)
    }
  }, [enabled, receive, refresh])

  useEffect(() => {
    if (!enabled || !showMovements || revision === undefined) return
    const controller = new AbortController()
    async function load() {
      const rows: ExtraMovement[] = []
      let before: number | undefined
      try {
        if (!supabase) throw new Error()
        while (!controller.signal.aborted) {
          let query = supabase.from('extra_cash_movements')
            .select('id,revision,kind,amount,balance_after,note,actor,created_at,receipt').lte('revision', revision)
          if (start) query = query.gte('movement_day', start)
          if (end) query = query.lte('movement_day', end)
          if (before !== undefined) query = query.lt('revision', before)
          const { data, error } = await query.order('revision', { ascending: false }).limit(pageSize).abortSignal(controller.signal)
          if (error) throw error
          rows.push(...data as ExtraMovement[])
          if (data.length < pageSize) break
          before = data[data.length - 1].revision
        }
        if (!controller.signal.aborted) setList({ key, rows })
      } catch {
        if (!controller.signal.aborted) setList({ key, rows: null })
      }
    }
    void load()
    return () => controller.abort()
  }, [enabled, showMovements, start, end, revision, key, refresh])

  const save: SaveExtraCash = async (id, revision, kind, amount, note, receipt) => {
    if (!supabase) throw new Error('No se pudo conectar.')
    const result = await supabase.rpc('record_extra_cash', {
      p_id: id, p_revision: revision, p_kind: kind, p_amount: amount, p_note: note.trim(), p_receipt: receipt ?? null,
    })
    if (result.error) {
      if (result.error.code === 'PT409') reload()
      throw result.error
    }
    receive(result.data)
  }
  return {
    fund: enabled ? fund : null, balanceFailed, rows: enabled && showMovements ? current?.rows ?? noMovements : noMovements,
    historyLoading: enabled && showMovements && !current && !balanceFailed,
    historyFailed: enabled && showMovements && (balanceFailed || current?.rows === null), reload, save,
  }
}

export function ExtraCashAdjustment({ fund, close, save }: { fund: ExtraBalance; close: () => void; save: SaveExtraCash }) {
  const [input, setInput] = useState((fund.balance / 100).toFixed(2))
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [stale, setStale] = useState(false)
  const [error, setError] = useState('')
  const references = useRef(new Map<string, string>())
  const amount = input.trim() ? cents(input) : NaN
  const valid = Number.isSafeInteger(amount) && amount >= 0 && amount <= limit && amount !== fund.balance
  return <Modal title="Ajustar saldo extra" close={() => { if (!busy) close() }}>
    <form className="form-stack" onSubmit={async event => {
      event.preventDefault()
      if (!valid || busy || stale) return
      setBusy(true)
      setError('')
      const key = JSON.stringify([amount, note.trim()])
      const id = references.current.get(key) ?? crypto.randomUUID()
      references.current.set(key, id)
      try {
        await save(id, fund.revision, 'ajuste', amount, note)
        close()
      } catch (cause) {
        if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'PT409') setStale(true)
        setError(cause && typeof cause === 'object' && 'message' in cause ? String(cause.message) : 'No se pudo guardar.')
      } finally {
        setBusy(false)
      }
    }}>
      <p>Saldo disponible <strong>{money(fund.balance)}</strong></p>
      <label>Nuevo saldo ($)<input type="number" inputMode="decimal" min="0" max={limit / 100} step="0.01"
        required value={input} disabled={busy || stale} onChange={event => setInput(event.target.value)}/></label>
      <label>Nota (opcional)<input maxLength={200} value={note} disabled={busy || stale} onChange={event => setNote(event.target.value)}/></label>
      {valid && <p>El ajuste registrará una {amount > fund.balance ? 'entrada' : 'salida'} de <strong>{money(Math.abs(amount - fund.balance))}</strong>.</p>}
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <button className="btn btn-primary btn-block" disabled={!valid || busy || stale}>{busy ? 'Guardando…' : 'Registrar ajuste'}</button>
    </form>
  </Modal>
}
