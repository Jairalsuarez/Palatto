import { ArrowRight, Bell, Clock, Pencil, Plus, Receipt, Search } from 'lucide-react'
import { Modal } from './Modal'
import { useEffect, useState } from 'react'
import { supabase } from './lib/supabase'

type RequestStatus = 'pending' | 'accepted' | 'rejected'
type RequestSummary = { name: string | null; takeaway: boolean | null; quantity: number; status: RequestStatus }
type Options = { canRequest: boolean; products: { id: string; name: string; price: number }[]; latest: RequestSummary | null }
type KitchenRequest = { id: string; orderId: string; number: number; name: string | null; takeaway: boolean | null; quantity: number }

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
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)
  const [confirm, setConfirm] = useState<'service' | 'product' | null>(null)
  const [quantity, setQuantity] = useState(1)
  const [sending, setSending] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [error, setError] = useState('')
  const latest = data?.latest
  useEffect(() => { if (latest) setSubmitted(false) }, [latest])
  if (!data || (!data.canRequest && !latest)) return null
  const selected = data.products.find(item => item.id === product)
  const pending = submitted || latest?.status === 'pending'
  const nextService = takeaway ? 'para servir' : 'para llevar'

  async function submit() {
    if (!supabase || sending || !confirm || (confirm === 'product' && !selected)) return
    setSending(true)
    setError('')
    try {
      const { error } = await supabase.rpc('request_pickup_edit', {
        p_token: token,
        p_product: confirm === 'product' ? product : null,
        p_quantity: confirm === 'product' ? quantity : 1,
        p_takeaway: confirm === 'service' ? !takeaway : null,
      })
      if (error) throw error
      setSubmitted(true)
      setEditing(false)
      setConfirm(null)
      setAdding(false)
      setProduct('')
      setQuantity(1)
      setSearch('')
      onSubmitted()
      refresh()
    } catch (error) { setError((error as { message?: string }).message ?? 'No se pudo enviar la solicitud.') }
    finally { setSending(false) }
  }

  return <section className="settings-card stack">
    <h2>Cambios del pedido</h2>
    {pending && <div className="alert alert-info" role="status"><Bell size={18}/><div><strong>Esperando la respuesta de cocina</strong><p>Tu solicitud está pendiente de confirmación.</p></div></div>}
    {!pending && latest && <p role="status">{requestLabel(latest)} · {latest.status === 'accepted' ? 'Aceptado' : 'No aceptado'}</p>}
    {!data.canRequest && <p>El pedido ya no admite cambios.</p>}
    {data.canRequest && !pending && <button type="button" className="btn btn-ghost btn-block" onClick={() => { setError(''); setEditing(true) }}><Pencil size={16}/>Editar pedido</button>}
    {editing && <Modal title={confirm ? 'Confirmar cambio' : 'Editar pedido'} close={() => {
      if (sending) return
      if (confirm) { setConfirm(null); setError(''); return }
      setEditing(false)
    }}>
      {confirm ? <div className="form-stack">
        <p>{confirm === 'service' ? '¿Estás seguro de que quieres tu pedido ' + nextService + '?' : '¿Quieres agregar ' + quantity + ' × ' + selected?.name + ' al pedido?'}</p>
        <p className="muted">La solicitud se enviará a cocina para su aprobación.</p>
        {error && <p role="alert">{error}</p>}
        <div className="pickup-addition-actions">
          <button type="button" className="btn btn-primary" disabled={sending} onClick={() => void submit()}>{sending ? 'Enviando…' : 'Sí, confirmar'}</button>
          <button type="button" className="btn btn-ghost" disabled={sending} onClick={() => { setConfirm(null); setError('') }}>Cancelar</button>
        </div>
      </div> : <div className="form-stack">
        <p className="pickup-ticket-heading"><Clock size={17} aria-hidden="true"/>
          {clockLabel ? <>{clockDescription} <strong>{clockLabel}</strong></> : 'Tiempo por confirmar'}
        </p>
        <div className="pickup-service-switch">
          <span>{takeaway ? 'Para llevar' : 'Para servir'}</span>
          <button type="button" role="switch" aria-label="Para llevar" aria-checked={takeaway} className={takeaway ? 'app-switch is-on' : 'app-switch'} onClick={() => setConfirm('service')}><span/></button>
        </div>
        <h3>Productos del pedido</h3>
        <ul className="pickup-customer-items" aria-label="Productos actuales">
          {items.map((item, index) => <li key={index}><Receipt size={15} aria-hidden="true"/>{item.quantity} × {item.name}</li>)}
        </ul>
        <button type="button" className="btn btn-ghost btn-block" onClick={() => setAdding(value => !value)} aria-expanded={adding}><Plus size={16}/>Agregar producto</button>
        {adding && <div className="form-stack">
          <label className="search"><Search size={16} aria-hidden="true"/><input aria-label="Buscar producto" placeholder="Buscar producto" value={search} onChange={event => setSearch(event.target.value)}/></label>
          <div className="pickup-product-picker">
            {data.products.filter(item => item.name.toLowerCase().includes(search.trim().toLowerCase())).map(item =>
              <button type="button" key={item.id} className="movement-category" aria-pressed={item.id === product} onClick={() => { setProduct(item.id); setQuantity(1) }}>{item.name}</button>
            )}
          </div>
          {selected && <form className="form-stack" onSubmit={event => { event.preventDefault(); setConfirm('product') }}>
            <label>Cantidad de {selected.name}<input type="number" required min="1" max="10" step="1" value={quantity || ''} onChange={event => setQuantity(Number(event.target.value))}/></label>
            <button className="btn btn-primary">Agregar al pedido</button>
          </form>}
        </div>}
      </div>}
    </Modal>}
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

export function KitchenAdditions({ orderId, openOrder }: { orderId?: string; openOrder?: (id: string) => void }) {
  const { data, refresh } = usePickupData<KitchenRequest[]>('list_pickup_additions')
  const requests = orderId ? data?.filter(request => request.orderId === orderId) : data
  if (!requests?.length) return null
  return <section className="settings-card stack">
    <h2>{orderId ? 'Cambio solicitado' : 'Solicitudes entrantes'}</h2>
    {requests.map(request => openOrder
      ? <button type="button" className="btn btn-ghost btn-block" key={request.id} onClick={() => openOrder(request.orderId)}>
        <Bell size={17}/>Ver solicitud del pedido #{request.number}<ArrowRight size={17}/>
      </button>
      : <KitchenAddition key={request.id} request={request} refresh={refresh}/>)}
  </section>
}
