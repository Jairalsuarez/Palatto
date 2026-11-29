import { Clock, Pencil, Plus, Receipt } from 'lucide-react'
import { Modal } from './Modal'
import { useEffect, useState } from 'react'
import { supabase } from './lib/supabase'

type RequestStatus = 'pending' | 'accepted' | 'rejected'
type RequestSummary = { name: string | null; takeaway: boolean | null; quantity: number; status: RequestStatus }
type Options = { canRequest: boolean; products: { id: string; name: string; price: number }[]; latest: RequestSummary | null }
type KitchenRequest = { id: string; number: number; name: string | null; takeaway: boolean | null; quantity: number }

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

export function PickupAdditionForm({ token, takeaway, items, clockLabel, clockDescription, onSubmitted }: {
  token: string
  takeaway: boolean
  items: { name: string; quantity: number }[]
  clockLabel: string | null
  clockDescription: string
  onSubmitted: () => void
}) {
  const { data, refresh } = usePickupData<Options>('pickup_addition_options', token)
  const [editing, setEditing] = useState(false)
  const [product, setProduct] = useState('')
  const [service, setService] = useState('')
  const [quantity, setQuantity] = useState(1)
  const [sending, setSending] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [error, setError] = useState('')
  const latest = data?.latest
  useEffect(() => { if (latest) setSubmitted(false) }, [latest])
  if (!data || (!data.canRequest && !latest)) return null
  return <section className="settings-card stack">
    <h2>Cambios del pedido</h2>
    {latest && <p role="status">{requestLabel(latest)} · {latest.status === 'pending' ? 'Espera la respuesta de cocina' : latest.status === 'accepted' ? 'Aceptado' : 'No aceptado'}</p>}
    {!data.canRequest && <p>El pedido ya no admite productos adicionales.</p>}
    {data.canRequest && latest?.status !== 'pending' && !submitted && <button type="button" className="btn btn-ghost btn-block" onClick={() => { setError(''); setEditing(true) }}><Pencil size={16}/>Editar pedido</button>}
    {editing && <Modal title="Editar pedido" close={() => { if (!sending) setEditing(false) }}>
      <form className="form-stack" onSubmit={async event => {
        event.preventDefault()
        if (!supabase || sending) return
        setSending(true)
        setError('')
        try {
          const { error } = await supabase.rpc('request_pickup_edit', { p_token: token, p_product: product || null, p_quantity: quantity || 1, p_takeaway: service === '' ? null : service === 'takeaway' })
          if (error) throw error
          setSubmitted(true)
          setEditing(false)
          setProduct('')
          setQuantity(1)
          setService('')
          onSubmitted()
          refresh()
        } catch (error) { setError((error as { message?: string }).message ?? 'No se pudo enviar la solicitud.') }
        finally { setSending(false) }
      }}>
        <p className="pickup-ticket-heading"><Clock size={17} aria-hidden="true"/>
          {clockLabel ? <>{clockDescription} <strong>{clockLabel}</strong></> : 'Tiempo por confirmar'}
        </p>
        <ul className="pickup-customer-items" aria-label="Productos actuales">
          {items.map((item, index) => <li key={index}><Receipt size={15} aria-hidden="true"/>{item.quantity} × {item.name}</li>)}
        </ul>
        <p>El tiempo se pausará hasta que cocina responda a tu solicitud.</p>
        <label>Servicio<select value={service} onChange={event => setService(event.target.value)}>
          <option value="">Mantener {takeaway ? 'para llevar' : 'para servir'}</option>
          <option value={takeaway ? 'serve' : 'takeaway'}>{takeaway ? 'Cambiar a para servir' : 'Cambiar a para llevar'}</option>
        </select></label>
        <label>Producto adicional<select value={product} onChange={event => setProduct(event.target.value)}>
          <option value="">Sin producto adicional</option>
          {data.products.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        {product && <label>Cantidad<input type="number" required min="1" max="10" step="1" value={quantity || ''} onChange={event => setQuantity(Number(event.target.value))}/></label>}
        {error && <p role="alert">{error}</p>}
        <button className="btn btn-primary" disabled={sending || (!product && !service)}><Plus size={16}/>{sending ? 'Enviando…' : 'Enviar solicitud'}</button>
      </form>
    </Modal>}
    {submitted && <p role="status">Espera a que cocina acepte el cambio.</p>}
  </section>
}

function requestLabel(request: Pick<RequestSummary, 'quantity' | 'name' | 'takeaway'>) {
  return [
    request.name ? request.quantity + ' × ' + request.name : '',
    request.takeaway == null ? '' : request.takeaway ? 'Cambiar a para llevar' : 'Cambiar a para servir',
  ].filter(Boolean).join(' · ')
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
    <p>{requestLabel(request)}</p>
    <label>Minutos adicionales<input required type="number" min="0" max="120" step="1" value={minutes} onChange={event => setMinutes(Number(event.target.value))}/></label>
    <div className="pickup-addition-actions">
      <button className="btn btn-primary" disabled={sending}>Aceptar cambios</button>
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
