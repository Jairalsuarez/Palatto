import { MapPin } from 'lucide-react'
import { PickupAdditionForm } from './PickupAdditions'
import { useEffect, useState } from 'react'
import { supabase } from './lib/supabase'

type Snapshot = {
  number: number
  code: string
  status: 'preparing' | 'ready' | 'delivered'
  readyAt: string | null
  amountDue: number
  paid: boolean
  items: { name: string; quantity: number }[] | null
}

const preferenceKey = 'palatto:pickup-notification-choice'
function readChoice() {
  try { return localStorage.getItem(preferenceKey) }
  catch { return null }
}

export function PickupTracking({ token }: { token: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>()
  const [error, setError] = useState(false)
  const [now, setNow] = useState(Date.now)
  const [choice, setChoice] = useState(readChoice)

  async function choose(enable: boolean) {
    let next = 'omit'
    if (enable && 'Notification' in window) {
      try {
        if (await Notification.requestPermission() === 'granted') next = 'enabled'
      } catch { /* Permission could not be granted on this device. */ }
    }
    try { localStorage.setItem(preferenceKey, next) } catch { /* Keep the choice for this visit. */ }
    setChoice(next)
  }
  useEffect(() => {
    let active = true
    let refreshing = false
    async function refresh() {
      if (refreshing) return
      refreshing = true
      try {
        const result = await supabase?.rpc('read_pickup_tracking', { p_token: token })
        if (!active) return
        if (!result || result.error) { setError(true); return }
        setError(false)
        setSnapshot(result.data)
      } catch {
        if (active) setError(true)
      } finally { refreshing = false }
    }
    void refresh()
    const poller = window.setInterval(refresh, 15000)
    const clock = window.setInterval(() => setNow(Date.now()), 1000)
    return () => { active = false; window.clearInterval(poller); window.clearInterval(clock) }
  }, [token])

  const seconds = snapshot?.readyAt && snapshot.status === 'preparing'
    ? Math.max(0, Math.ceil((Date.parse(snapshot.readyAt) - now) / 1000)) : null
  const status = snapshot?.status
  const estimatedTimeReached = seconds === 0
  useEffect(() => {
    if (choice !== 'enabled' || !status || status === 'delivered' || !('Notification' in window) || Notification.permission !== 'granted') return
    if (status !== 'ready' && !estimatedTimeReached) return
    if (!navigator.serviceWorker) return
    const ready = status === 'ready'
    const tag = 'palatto-pickup-' + token + (ready ? '-ready' : '-estimate')
    if (sessionStorage.getItem(tag)) return
    sessionStorage.setItem(tag, '1')
    void navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).then(registration =>
      registration.showNotification(ready ? 'Tu pedido está listo' : 'Se cumplió el tiempo estimado', {
        body: ready ? 'Ya puedes pasar a retirarlo en Palatto.' : 'Consulta el seguimiento para confirmar si ya puedes retirarlo.',
        tag,
        data: { url: window.location.href },
      }),
    ).catch(() => sessionStorage.removeItem(tag))
  }, [choice, estimatedTimeReached, status, token])

  const amount = new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD' })
  return <main className="pickup-tracking stack">
    <header className="pickup-brand">
      <img src="/palatto-logo.png" alt="" width="58" height="58"/>
      <div><strong>My Palatto</strong><p>Hamburguesas, alitas y más</p></div>
    </header>
    <h1>{snapshot ? 'Pedido #' + snapshot.number : 'Seguimiento de pedido'}</h1>
    {error && <p role="status">No pudimos actualizar el pedido. Volveremos a intentarlo.</p>}
    {snapshot === undefined && !error && <p>Cargando pedido…</p>}
    {snapshot === null && <p>El enlace ya no está disponible. Pide uno nuevo a Palatto.</p>}
    {snapshot && <>
      {choice === null && 'Notification' in window && snapshot.status !== 'delivered' && <section className="settings-card stack">
        <h2>¿Quieres recibir avisos del pedido?</h2>
        <p>Te avisaremos mientras mantengas abierto el seguimiento.</p>
        <button type="button" className="btn btn-primary" onClick={() => void choose(true)}>Activar avisos</button>
        <button type="button" className="btn btn-ghost" onClick={() => void choose(false)}>Omitir</button>
      </section>}
      <section className="settings-card stack">
        <h2>{snapshot.status === 'ready' ? 'Listo para retirar' : snapshot.status === 'delivered' ? 'Entregado' : 'En preparación'}</h2>
        {seconds !== null && (seconds > 0
          ? <p>Tiempo estimado restante <strong>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</strong></p>
          : <p>Se cumplió el tiempo estimado. Estamos esperando la confirmación de cocina.</p>)}
        <div className="detail-total"><span>Código de retiro</span><strong>{snapshot.code}</strong></div>
        <div className="detail-total"><span>{snapshot.paid ? 'Pagado · Saldo pendiente' : 'Total pendiente'}</span><strong>{amount.format(snapshot.amountDue / 100)}</strong></div>
      </section>
      <section className="settings-card stack">
        <h2>Tu pedido</h2>
        <ul>{snapshot.items?.map((item, index) => <li key={index}>{item.quantity} × {item.name}</li>)}</ul>
      </section>
      <PickupAdditionForm token={token}/>
    </>}
    <section className="settings-card stack">
      <h2>Retira en My Palatto</h2>
      <a className="btn btn-ghost" href="https://www.google.com/maps/place/My+Palatto/@-0.8983292,-79.4919345,17z/data=!4m6!3m5!1s0x902b490053edb47d:0x188f7127ef0b08f3!8m2!3d-0.8983292!4d-79.4893596!16s%2Fg%2F11lzslgb_v" target="_blank" rel="noopener noreferrer"><MapPin size={18}/>Ver ubicación en Google Maps</a>
    </section>
  </main>
}
