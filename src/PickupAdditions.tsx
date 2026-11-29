import { useEffect, useState } from 'react'
import { supabase } from './lib/supabase'

type RequestStatus = 'pending' | 'accepted' | 'rejected'
type RequestSummary = { name: string; quantity: number; status: RequestStatus }
type Options = { canRequest: boolean; products: { id: string; name: string; price: number }[]; latest: RequestSummary | null }
type KitchenRequest = { id: string; number: number; name: string; quantity: number }

function usePickupData<T>(rpc: string, token?: string) {
  const [data, setData] = useState<T>()
  const [version, setVersion] = useState(0)
  useEffect(() => {
    let active = true
    let loading = false
    async function load() {
      if (loading || !supabase) return
      loading = true
      try {
        const result = await supabase.rpc(rpc, token ? { p_token: token } : undefined)
        if (active && !result.error) setData(result.data ?? undefined)
      } finally { loading = false }
    }
    void load()
    const timer = window.setInterval(load, 10000)
    return () => { active = false; window.clearInterval(timer) }
  }, [rpc, token, version])
  return { data, refresh: () => setVersion(value => value + 1) }
}

export function PickupAdditionForm({ token }: { token: string }) {
  const { data, refresh } = usePickupData<Options>('pickup_addition_options', token)
  const [product, setProduct] = useState('')
  const [quantity, setQuantity] = useState(1)
  const [sending, setSending] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [error, setError] = useState('')
  const latest = data?.latest
  useEffect(() => { if (latest?.status === 'pending') setSubmitted(false) }, [latest?.status])
  if (!data || (!data.canRequest && !latest)) return null
  return <section className="settings-card stack">
    <h2>Agregar productos</h2>
    {latest && <p role="status">{latest.quantity} × {latest.name} · {latest.status === 'pending' ? 'Pendiente de cocina' : latest.status === 'accepted' ? 'Aceptado' : 'No aceptado'}</p>}
    {!data.canRequest && <p>El pedido ya no admite productos adicionales.</p>}
    {data.canRequest && latest?.status !== 'pending' && !submitted && <details>
      <summary className="notification-category-summary pickup-addition-summary">Pedir un producto adicional <strong aria-hidden="true">+</strong></summary>
      <form className="form-stack" onSubmit={async event => {
        event.preventDefault()
        if (!supabase || sending) return
        setSending(true)
        setError('')
        try {
          const { error } = await supabase.rpc('request_pickup_addition', { p_token: token, p_product: product, p_quantity: quantity })
          if (error) throw error
          setSubmitted(true)
          refresh()
        } catch (error) { setError((error as { message?: string }).message ?? 'No se pudo enviar la solicitud.') }
        finally { setSending(false) }
      }}>
        <p>Cocina confirmará si puede añadirlo y si necesita más tiempo.</p>
        <label>Producto<select required value={product} onChange={event => setProduct(event.target.value)}>
          <option value="">Elige un producto</option>
          {data.products.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label>Cantidad<input type="number" required min="1" max="10" step="1" value={quantity || ''} onChange={event => setQuantity(Number(event.target.value))}/></label>
        <button className="btn btn-primary" disabled={sending || !product}>Enviar solicitud</button>
      </form>
    </details>}
    {submitted && <p role="status">Solicitud enviada a cocina.</p>}
    {error && <p role="alert">{error}</p>}
  </section>
}

function KitchenAddition({ request, refresh }: { request: KitchenRequest; refresh: () => void }) {
  const [minutes, setMinutes] = useState(0)
  const [sending, setSending] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')
  if (done) return null

  async function respond(accept: boolean) {
    if (!supabase || sending) return
    setSending(true)
    setError('')
    try {
      const { error } = await supabase.rpc('resolve_pickup_addition', { p_request: request.id, p_accept: accept, p_extra_minutes: accept ? minutes : 0 })
      if (error) throw error
      setDone(true)
      refresh()
    } catch (error) { setError((error as { message?: string }).message ?? 'No se pudo responder.') }
    finally { setSending(false) }
  }
  return <form className="form-stack" onSubmit={event => { event.preventDefault(); void respond(true) }}>
    <h3>Pedido #{request.number}</h3>
    <p>{request.quantity} × {request.name}</p>
    <label>Minutos adicionales<input required type="number" min="0" max="120" step="1" value={minutes} onChange={event => setMinutes(Number(event.target.value))}/></label>
    <div className="pickup-addition-actions">
      <button className="btn btn-primary" disabled={sending}>Aceptar y agregar</button>
      <button type="button" className="btn btn-ghost" disabled={sending} onClick={() => void respond(false)}>Rechazar</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </form>
}

export function KitchenAdditions() {
  const { data, refresh } = usePickupData<KitchenRequest[]>('list_pickup_additions')
  if (!data?.length) return null
  return <section className="settings-card stack">
    <h2>Solicitudes de clientes</h2>
    {data.map(request => <KitchenAddition key={request.id} request={request} refresh={refresh}/>)}
  </section>
}
