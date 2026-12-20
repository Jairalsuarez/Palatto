import { Bell, CheckCircle2, Clock, MapPin, Package, Receipt } from 'lucide-react'
import { PickupAdditionForm } from './PickupAdditions'
import { useEffect, useRef, useState } from 'react'
import { supabase } from './lib/supabase'
import { decodeVapidKey, pickupPushAction } from './lib/push'
import { pickupNotices } from '../supabase/functions/_shared/pickupNotices'

type Snapshot = {
  code: string | null
  readyRemindedAt?: string | null
  status: 'preparing' | 'ready' | 'delivered'
  readyAt: string | null
  pausedAt: string | null
  expiresAt: string
  takeaway: boolean
  pickup?: boolean
  requiresKitchenConfirmation?: boolean
  amountDue: number
  paid: boolean
  items: { name: string; quantity: number }[] | null
}

const preferenceKey = 'palatto:pickup-notification-choice'
const pickupPushKey = import.meta.env.VITE_VAPID_PUBLIC_KEY
function readChoice() {
  try { return localStorage.getItem(preferenceKey) }
  catch { return null }
}

export function PickupTracking({ token, whatsapp }: { token: string; whatsapp: boolean }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>()
  const [error, setError] = useState(false)
  const [now, setNow] = useState(Date.now)
  const refreshOrder = useRef<() => void>(() => {})
  const openedToken = useRef<string | null>(null)
  const [choice, setChoice] = useState(readChoice)
  const [pushStatus, setPushStatus] = useState<'off' | 'connecting' | 'on' | 'unavailable'>('off')
  const [pushAttempt, setPushAttempt] = useState(0)
  const localNotice = useRef('')

  async function choose(enable: boolean) {
    let next = 'omit'
    if (enable && 'Notification' in window) {
      try {
        if (await Notification.requestPermission() === 'granted') next = 'enabled'
      } catch { /* Permission could not be granted on this device. */ }
    }
    try { localStorage.setItem(preferenceKey, next) } catch { /* Keep the choice for this visit. */ }
    setChoice(next)
    if (enable) setPushAttempt(attempt => attempt + 1)
  }
  useEffect(() => {
    let active = true
    let refreshing = false
    let refreshPending = false
    let channel: ReturnType<NonNullable<typeof supabase>['channel']> | undefined
    async function refresh() {
      if (!active) return
      if (refreshing) { refreshPending = true; return }
      refreshing = true
      const recordOpening = whatsapp && openedToken.current !== token
      try {
        const result = await supabase?.rpc(recordOpening ? 'open_whatsapp_pickup_tracking' : 'read_pickup_tracking', { p_token: token })
        if (!active) return
        if (!result || result.error) { setError(true); return }
        if (recordOpening) openedToken.current = token
        setError(false)
        setSnapshot(result.data)
      } catch {
        if (active) setError(true)
      } finally {
        refreshing = false
        if (refreshPending) { refreshPending = false; void refresh() }
      }
    }
    function refreshVisible() {
      if (document.visibilityState === 'visible') {
        setNow(Date.now())
        void refresh()
      }
    }
    refreshOrder.current = () => void refresh()
    queueMicrotask(() => {
      if (!active) return
      void refresh()
      if (/^[0-9a-f-]{36}$/i.test(token)) {
        channel = supabase?.channel('pickup:' + token.toLowerCase())
          .on('broadcast', { event: 'ready-reminder' }, () => void refresh())
          .subscribe()
      }
    })
    const poller = window.setInterval(refreshVisible, 15000)
    document.addEventListener('visibilitychange', refreshVisible)
    return () => {
      active = false
      window.clearInterval(poller)
      document.removeEventListener('visibilitychange', refreshVisible)
      if (channel) void supabase?.removeChannel(channel)
    }
  }, [token, whatsapp])

  const countdownActive = Boolean(choice !== null && snapshot && (snapshot.status === 'delivered'
    || (snapshot.status === 'preparing' && snapshot.readyAt && !snapshot.pausedAt)))
  useEffect(() => {
    if (!countdownActive) return
    const clock = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(clock)
  }, [countdownActive])

  const seconds = snapshot?.readyAt && snapshot.status === 'preparing'
    ? Math.max(0, Math.ceil((Date.parse(snapshot.readyAt) - (snapshot.pausedAt ? Date.parse(snapshot.pausedAt) : now)) / 1000)) : null
  const status = snapshot?.status
  const trackable = Boolean(snapshot && status !== 'delivered' && Date.parse(snapshot.expiresAt) > now)
  const notificationPermission = 'Notification' in window ? Notification.permission : 'unsupported'
  const pickup = snapshot?.pickup ?? snapshot?.takeaway
  const waitingForKitchen = status === 'preparing' && (snapshot?.requiresKitchenConfirmation ?? snapshot?.takeaway)
  const clockLabel = status === 'ready' ? '00:00' : seconds === null ? null
    : Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  const clockDescription = status === 'ready' ? 'Preparación terminada'
    : snapshot?.pausedAt ? 'Tiempo pausado' : 'Tiempo restante'

  useEffect(() => {
    if (!trackable || choice !== 'enabled') return
    if (!pickupPushKey || !('serviceWorker' in navigator) || !('PushManager' in window)
        || !('Notification' in window) || Notification.permission !== 'granted') {
      setPushStatus('unavailable')
      return
    }
    let active = true
    setPushStatus('connecting')
    async function subscribe() {
      try {
        await navigator.serviceWorker.register('/sw.js')
        const registration = await navigator.serviceWorker.ready
        if (!active) return
        const subscription = await registration.pushManager.getSubscription() ?? await registration.pushManager.subscribe({
          userVisibleOnly: true, applicationServerKey: decodeVapidKey(pickupPushKey),
        })
        if (!active) return
        await pickupPushAction({ action: 'subscribe_pickup', token, subscription: subscription.toJSON() })
        if (active) setPushStatus('on')
      } catch {
        if (active) setPushStatus('unavailable')
      }
    }
    void subscribe()
    return () => { active = false }
  }, [choice, pushAttempt, token, trackable])

  useEffect(() => {
    if (!trackable || choice !== 'enabled' || status !== 'ready' || pushStatus !== 'unavailable'
        || !('Notification' in window) || Notification.permission !== 'granted') return
    if (!navigator.serviceWorker) return
    const tag = 'palatto-pickup-' + token + '-ready'
    const version = `${snapshot?.readyAt ?? ''}:${snapshot?.readyRemindedAt ?? ''}`
    if (localNotice.current === version) return
    try { if (sessionStorage.getItem(tag) === version) return } catch { /* Keep the deduplication in memory. */ }
    localNotice.current = version
    const notice = snapshot?.readyRemindedAt ? pickupNotices.reminder : pickupNotices.ready
    void navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).then(registration =>
      registration.showNotification(pickup ? notice.title : 'Su pedido ya está listo', {
        body: pickup ? notice.body : 'Gracias por su paciencia. Su pedido está listo para servir.',
        tag,
        data: { url: window.location.href },
      }),
    ).then(() => {
      try { sessionStorage.setItem(tag, version) } catch { /* The notice was already shown. */ }
    }).catch(() => { if (localNotice.current === version) localNotice.current = '' })
  }, [choice, snapshot?.readyAt, snapshot?.readyRemindedAt, pickup, pushStatus, status, token, trackable])

  if (choice === null) return <main className="pickup-tracking stack">
    <section className="settings-card stack pickup-permission">
      <Bell size={28} aria-hidden="true"/>
      <h1>Activa las notificaciones</h1>
      <p>Activa los avisos para saber cuándo está listo tu pedido y recibir respuestas a los cambios que solicites.</p>
      <button className="btn btn-primary" onClick={() => void choose(true)}>Activar notificaciones</button>
      <button className="btn btn-ghost" onClick={() => void choose(false)}>Omitir</button>
    </section>
  </main>
  const author = <footer className="pickup-credit">Creado por <a href="/jair" target="_blank" rel="noopener noreferrer">Jair Suárez ❤️</a></footer>
  const expiresIn = snapshot ? Math.max(0, Math.ceil((Date.parse(snapshot.expiresAt) - now) / 60000)) : 0
  if (snapshot?.status === 'delivered' && expiresIn > 0) return <main className="pickup-tracking stack">
    <section className="settings-card stack pickup-permission">
      <CheckCircle2 size={32} aria-hidden="true"/>
      <h1>Gracias por comprar en My Palatto</h1>
      <p>El enlace se cierra 10 minutos después de la entrega. Quedan {expiresIn} min.</p>
    </section>
    {author}
  </main>
  if (snapshot === null || (snapshot && expiresIn === 0)) return <main className="pickup-tracking stack">
    <h1>El enlace ya no está disponible</h1>
    <p>Gracias por comprar en My Palatto.</p>
    {author}
  </main>
  const amount = new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD' })
  return <main className="pickup-tracking stack">
    <header className="pickup-brand">
      <img src="/palatto-logo.png" alt="" width="58" height="58"/>
      <div><strong>My Palatto</strong><p>Hamburguesas, alitas y más</p></div>
    </header>
    <h1>Tu pedido</h1>
    {snapshot?.status === 'ready' && <section className="settings-card stack" role="status" key={snapshot.readyRemindedAt ?? 'ready'}>
      <strong>{snapshot.readyRemindedAt && pickup ? pickupNotices.reminder.title : pickupNotices.ready.title}</strong>
      <p>{pickup ? (snapshot.readyRemindedAt ? pickupNotices.reminder.body : pickupNotices.ready.body) : 'Gracias por su paciencia. Su pedido está listo para servir.'}</p>
    </section>}
    {error && <p role="status">No pudimos actualizar el pedido. Volveremos a intentarlo.</p>}
    {snapshot === undefined && !error && <p>Cargando pedido…</p>}
    {snapshot && <article className={snapshot.paid ? 'order-card paid pickup-customer-card' : 'order-card pickup-customer-card'}>
      <div className="order-top">
        <span className={snapshot.status === 'ready' ? 'chip chip-done' : 'chip chip-live'}>
          <i aria-hidden="true"/>{snapshot.status === 'ready' ? pickup ? 'Listo para retirar' : 'Listo para servir' : 'En preparación'}
        </span>
        <span className="pickup-customer-clock">
          <Clock size={18} aria-hidden="true"/>
          {clockLabel ? <strong aria-label={clockDescription + ': ' + clockLabel}>{clockLabel}</strong> : <small>Tiempo por confirmar</small>}
        </span>
      </div>
      {snapshot.pausedAt && <p className="order-meta" role="status">Tiempo pausado · Esperando a cocina</p>}
      {waitingForKitchen && <p className="order-meta">Espera a que el cocinero confirme que tu pedido está listo.</p>}
      <div className="order-meta pickup-ticket-heading"><Package size={15} aria-hidden="true"/>{snapshot.takeaway ? 'Para llevar' : 'Para servir'}</div>
      <ul className="pickup-customer-items" aria-label="Productos">
        {snapshot.items?.map((item, index) => <li key={index}><Receipt size={15} aria-hidden="true"/><span>{item.quantity} × {item.name}</span></li>)}
      </ul>
      <div className="pickup-customer-total">
        <div><small>{snapshot.paid ? 'Pagado' : 'Total pendiente'}</small>{!snapshot.paid && <strong className="order-total">{amount.format(snapshot.amountDue / 100)}</strong>}</div>
        {snapshot.code && <span className="pickup-code order-pickup-code"><b>Código</b><strong>{snapshot.code}</strong></span>}
      </div>
      <PickupAdditionForm token={token} takeaway={snapshot.takeaway} items={snapshot.items ?? []} clockLabel={clockLabel} clockDescription={clockDescription} onSubmitted={() => refreshOrder.current()}/>
    </article>}
    <section className="settings-card stack">
      <h2>Retira en My Palatto</h2>
      <a className="btn btn-ghost" href="https://www.google.com/maps/place/My+Palatto/@-0.8983292,-79.4919345,17z/data=!4m6!3m5!1s0x902b490053edb47d:0x188f7127ef0b08f3!8m2!3d-0.8983292!4d-79.4893596!16s%2Fg%2F11lzslgb_v" target="_blank" rel="noopener noreferrer"><MapPin size={18}/>Ver ubicación en Google Maps</a>
    </section>
    {trackable && pushStatus !== 'on' && <section className="settings-card stack">
      {pushStatus === 'connecting'
        ? <p role="status">Activando notificaciones…</p>
        : <>
            {pushStatus === 'unavailable' && <p role="status">Los avisos del pedido están disponibles en esta página. Este navegador aún no recibe notificaciones push.</p>}
            {notificationPermission === 'denied' ? <p>Para recibir avisos, permite las notificaciones en los ajustes del sitio.</p>
              : notificationPermission === 'unsupported' ? <p>Abre el enlace en un navegador compatible con notificaciones.</p>
              : <button type="button" className="btn btn-ghost" onClick={() => void choose(true)}><Bell size={18}/>Activar notificaciones</button>}
          </>}
    </section>}
    {author}
  </main>
}
