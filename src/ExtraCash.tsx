import { useCallback, useEffect, useState } from 'react'
import { supabase } from './lib/supabase'

export type ExtraBalance = { balance: number; revision: number }
export type ExtraMovementKind = 'ingreso' | 'retiro' | 'gasto' | 'ajuste'
export type ExtraMovement = {
  id: string; revision: number; kind: ExtraMovementKind; amount: number; balance_after: number;
  note: string; actor: string; created_at: string; receipt: string | null
}
export type SaveExtraCash = (id: string, revision: number, kind: ExtraMovementKind, amount: number, note: string, receipt?: string | null) => Promise<void>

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
