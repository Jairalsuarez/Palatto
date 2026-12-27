import { useInventory } from './lib/inventory'
import { KitchenAdditions, usePendingPickupOrders } from './PickupAdditions'
import { supabase } from './lib/supabase'
import { notificationActions, normalizePreferences, type NotificationPreferences } from '../supabase/functions/_shared/notificationPreferences'
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Fragment } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  ArrowLeftRight, ArrowDownLeft, ArrowRight, ArrowUpDown, ArrowUpRight, Banknote, BarChart3, Bell, BookOpen, Boxes, CalendarDays, ChartNoAxesCombined, Check, CheckCheck,
  ChevronLeft, ChevronRight, ClipboardList, Coffee, Download, Flame, History, House, KeyRound, LogOut, Minus, Moon, PackageOpen,
  Eye, EyeOff, ListFilter, Pencil, Plus, Power, QrCode, Receipt, RefreshCw, RotateCcw, Search, ShieldCheck, ShoppingBag, Sparkles, Sun, Trash2, Users, Utensils, Wrench, X, Zap, WalletCards, Image as ImageIcon,
} from 'lucide-react'
import { Modal } from './Modal'
import { ExtraCashAdjustment, useExtraCash } from './ExtraCash'
import type { ExtraBalance, ExtraMovement, SaveExtraCash } from './ExtraCash'
import { useRestaurant } from './lib/useRestaurant'
import type { DrinkCount, Restaurant } from './lib/useRestaurant'
import { additionalKitchenItems, preparationTimerRunning, preparationWindowEnded, itemIsDrink, itemTotal, cashAccountLabels, gainBalance, canCash, canEdit, canKitchen, canMenu, canTakeOrders, cents, displayNumber, displayNumericText, labels, money, isReopenedOrderInProcess, orderFinalized, orderHasPickup, orderKitchenReady, orderService, orderTotal, learnPreparationTimes, estimatePreparation, roles, setSensitiveValuesHidden, takeawayConversionFee, total } from './lib/domain'
import type { AccountTransfer, Business, CashAccount, Item, Method, Movement, Order, OrderPayment, Product, Profile, Role } from './lib/domain'
import { correctedOrderPayments, dailyCashSummary, dayKey, historyGroup, historyGroupLabel, isOrderAmountCorrection, isOrderCharge, isOrderVoid, shiftDay, TZ, type DateRange, type HistoryGrouping } from './lib/analytics'
import { createMovementMatcher, movementAccountLabels, movementKindLabel, type MovementAccount } from './lib/movementSearch'
import { OrderList, PrepClock } from './OrderList'
import { ReceiptPage, ReceiptPreviewThumb } from './ReceiptViewer'
import { ReceiptUpload, type ReceiptUploadState } from './ReceiptUpload'
import { consumeReceiptChooserBack, reuseReceiptChooserEntry } from './lib/receiptChooserHistory'
import { AppLoading, reloadPage } from './AppLoading'
import { receiptName } from './lib/receipts'
import type { ReceiptPhoto } from './lib/receipts'
import { PaymentMethodIcon, PaymentMethodTag } from './PaymentMethodTag'
import { WhatsAppIcon } from './WhatsAppIcon'
import { releaseNotes } from './releaseNotes'
import { decodeVapidKey } from './lib/push'

const loadReports = () => import('./Reports')
const loadInventory = () => import('./Inventory')
const Reports = lazy(() => loadReports().then(module => ({ default: module.Reports })))
const Inventory = lazy(() => loadInventory().then(module => ({ default: module.Inventory })))

type Page = 'pedidos' | 'nuevo' | 'cajas' | 'menu' | 'equipo' | 'reportes' | 'insumos' | 'cuenta' | 'resumen' | 'bebidas' | 'notificaciones' | 'foto'
type Route = { page: Page; cashBusiness: Business | null; photo?: ReceiptPhoto | null }

const tabs = [
  { id: 'pedidos', label: 'Inicio', icon: House },
  { id: 'insumos', label: 'Insumos', icon: Boxes, preload: loadInventory },
  { id: 'nuevo', label: 'Nuevo', icon: Plus },
  { id: 'reportes', label: 'Reportes', icon: ChartNoAxesCombined, preload: loadReports },
  { id: 'menu', label: 'Menú', icon: Utensils },
] as const

const number = (n: number) => displayNumber(n)
const dateTime = (d: string) => displayNumericText(new Date(d).toLocaleString('es-EC', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))
const movementDayLabel = (key: string) => {
  const todayKey = dayKey(new Date())
  const yesterdayKey = dayKey(new Date(Date.now() - 24 * 60 * 60 * 1000))
  if (key === todayKey) return 'Hoy'
  if (key === yesterdayKey) return 'Ayer'
  const [year, month, day] = key.split('-').map(Number)
  return new Intl.DateTimeFormat('es-EC', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(Date.UTC(year, month - 1, day, 17)))
}
const today = () => displayNumericText(new Date().toLocaleDateString('es-EC', { weekday: 'long', day: 'numeric', month: 'long' }))
function pickupUrl(token: string, whatsapp = false) {
  const url = new URL('/', window.location.origin)
  const params = new URLSearchParams({ retiro: token })
  if (whatsapp) params.set('origen', 'whatsapp')
  url.hash = params.toString()
  return url.href
}

type PickupShareOrder = { id: string; number?: number }

function PickupWhatsAppShare({ app, order, close }: { app: Restaurant; order: PickupShareOrder; close: () => void }) {
  const [recipient, setRecipient] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  return <Modal title="Compartir por WhatsApp" close={() => { if (!sending) close() }}>
    <form className="form-stack" onSubmit={async event => {
      event.preventDefault()
      if (sending) return
      setSending(true)
      setError('')
      try {
        if (await sharePickupCode(app, order, true, recipient)) close()
        else setError('No se pudo crear el enlace de seguimiento. Inténtalo de nuevo.')
      } catch {
        setError('No se pudo abrir WhatsApp. Inténtalo de nuevo.')
      } finally {
        setSending(false)
      }
    }}>
      <label>Nombre del cliente (opcional)
        <input type="text" maxLength={80} autoComplete="off" autoCapitalize="words" disabled={sending}
          value={recipient} onChange={event => setRecipient(event.target.value)}/>
      </label>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <button className="btn btn-primary btn-block" disabled={sending}>
        <WhatsAppIcon size={18} aria-hidden={true}/>{sending ? 'Preparando mensaje…' : 'Abrir WhatsApp'}
      </button>
    </form>
  </Modal>
}

function PickupWhatsAppButton({ app, order, className, children }: {
  app: Restaurant; order: PickupShareOrder; className: string; children: ReactNode
}) {
  const [sharing, setSharing] = useState(false)
  return <>
    <button className={className} type="button" onClick={() => setSharing(true)}>{children}</button>
    {sharing && <PickupWhatsAppShare app={app} order={order} close={() => setSharing(false)}/>}
  </>
}

function PickupPinShare({ app, orderId, orderNumber, exit, compact = false, whatsapp = true }: {
  app: Restaurant; orderId: string; orderNumber?: number; exit: () => void; compact?: boolean; whatsapp?: boolean
}) {
  const [qrOpen, setQrOpen] = useState(false)
  const [qr, setQr] = useState<string>()
  const [error, setError] = useState('')

  async function showQr() {
    setQrOpen(true)
    setQr(undefined)
    setError('')
    try {
      const [result, { toDataURL }] = await Promise.all([
        supabase?.rpc('share_pickup_tracking', { p_order_id: orderId }),
        import('qrcode'),
      ])
      if (result?.error || !result?.data?.token || (!compact && !result.data.code)) throw new Error('Enlace no disponible')
      setQr(await toDataURL(pickupUrl(result.data.token), { width: 280, margin: 4, errorCorrectionLevel: 'M' }))
    } catch { setError('No se pudo generar el QR.') }
  }

  return <>
    {whatsapp && <PickupWhatsAppButton app={app} order={{ id: orderId, number: orderNumber }} className={compact ? 'btn btn-ghost btn-sm' : 'btn btn-primary btn-block'}>
      <WhatsAppIcon size={compact ? 16 : 20} aria-hidden={true}/>Enviar por WhatsApp
    </PickupWhatsAppButton>}
    <button type="button" className={compact ? 'btn btn-ghost btn-sm' : 'btn btn-ghost btn-block'} onClick={() => void showQr()}><QrCode size={17} aria-hidden="true"/>Mostrar QR</button>
    {qrOpen && <Modal title="QR del pedido" close={exit} backdropClose hideClose lockScroll={false}>
      <div className="form-stack">
        <div className="pickup-qr-preview">
          {qr ? <img src={qr} alt="Código QR del enlace de seguimiento del pedido" width={280} height={280}/> : error ? <p role="alert">{error}</p> : <p role="status">Generando QR…</p>}
        </div>
        <button type="button" className="btn btn-primary btn-block" onClick={exit}>Salir</button>
      </div>
    </Modal>}
  </>
}
async function sharePickupCode(app: Restaurant, order: PickupShareOrder, whatsapp = false, recipient = '') {
  const composer = whatsapp ? window.open('about:blank', '_blank') : null
  if (composer) composer.opener = null
  let tracking
  try {
    const result = await supabase?.rpc(whatsapp ? 'share_pickup_whatsapp' : 'share_pickup_tracking', { p_order_id: order.id })
    if (result?.error || !result?.data?.token) throw new Error('Enlace de seguimiento no disponible')
    tracking = result.data
  } catch {
    composer?.close()
    if (!whatsapp) app.setError('No se pudo crear el enlace de seguimiento.')
    return false
  }
  const { token, code, amountDue } = tracking
  const amount = new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD' }).format(amountDue / 100)
  const name = recipient.trim().replace(/\s+/g, ' ')
  const greeting = name ? `¡Hola, ${name}! Gracias por tu compra en My Palatto.` : '¡Gracias por tu compra en My Palatto!'
  const text = [
    greeting,
    ...(code ? ['Código de retiro: ' + code] : []),
    'Total pendiente: ' + amount,
    'Revisa cuánto falta para que esté listo tu pedido aquí:',
    pickupUrl(token, whatsapp),
  ].join('\n')
  if (whatsapp) {
    const destination = 'https://wa.me/?text=' + encodeURIComponent(text)
    if (composer?.closed) return false
    if (composer) composer.location.replace(destination)
    else window.location.assign(destination)
    return true
  }
  if (!navigator.share) {
    try {
      await navigator.clipboard.writeText(text)
      app.setNotice('Mensaje copiado. Compártelo con el cliente.')
    } catch { app.setError('No se pudo copiar el mensaje de retiro.') }
    return
  }
  try {
    await navigator.share({ title: order.number === undefined ? 'Seguimiento del pedido' : `Seguimiento · Pedido #${number(order.number)}`, text })
    if (code) await app.markPickupCodeShared(order.id)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return
    app.setError(error instanceof Error ? error.message : 'No se pudo compartir el código de retiro.')
  }
}
const notificationsSeenKey = 'palatto:notifications-seen'
const notificationPreferenceKey = (profileId: string) => 'palatto:notification-preferences:' + profileId
const pushDisabledKey = (profileId: string) => 'palatto:push-disabled:' + profileId
function readNotificationPreferences(profileId: string): NotificationPreferences {
  try { return normalizePreferences(JSON.parse(localStorage.getItem(notificationPreferenceKey(profileId)) || '{}')) }
  catch { return normalizePreferences(null) }
}
function Empty({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return <div className="empty">
    <span className="empty-icon"><ShoppingBag size={26} aria-hidden="true"/></span>
    <h3>{title}</h3>
    <p>{children}</p>
    {action}
  </div>
}

function Login({ app }: { app: Restaurant }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  return <main className="signin">
    <section className="signin-card" aria-label="Ingresar a Palatto">
      <img className="signin-logo" src="/palatto-logo.png" alt="Palatto"/>
      <div className="signin-heading">
        <h1>Bienvenido</h1>
      </div>
      <form className="form-stack" onSubmit={event => { event.preventDefault(); void app.login(email, password) }}>
        <label>Correo electrónico
          <input type="email" autoComplete="username" inputMode="email" placeholder="tu@correo.com" value={email} onChange={event => setEmail(event.target.value)} required/>
        </label>
        <label>Contraseña
          <input type="password" autoComplete="current-password" placeholder="••••••••" value={password} onChange={event => setPassword(event.target.value)} required/>
        </label>
        {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
        <button className="btn btn-primary btn-lg btn-block" disabled={app.busy}>{app.busy ? 'Entrando…' : 'Entrar'}<ArrowRight size={19} aria-hidden="true"/></button>
      </form>
    </section>
  </main>
}

export default function App() {
  const app = useRestaurant()
  const inventory = useInventory(app.dataReady ? app.profile : null, app.role)
  const [installPrompt, setInstallPrompt] = useState<Event | null>(null)
  const [installed, setInstalled] = useState(false)
  const [updateAvailable, setUpdateAvailable] = useState(false)
  const waitingWorkerRef = useRef<ServiceWorker | null>(null)
  const applyingUpdate = useRef(false)
  const [page, setPage] = useState<Page>('pedidos')
  const [appearance, setAppearance] = useState(() => ({
    theme: localStorage.getItem('palatto:theme') || 'light',
    accent: localStorage.getItem('palatto:accent') || 'copper',
  }))
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches)
  const darkAppearance = appearance.theme === 'dark' || (appearance.theme === 'system' && systemDark)
  const mainRef = useRef<HTMLElement>(null)
  const previousPage = useRef(page)
  const resetPageScroll = useRef(false)
  const skipPageMotion = useRef(false)
  const [editing, setEditing] = useState<Order | undefined>()
  const [cashBusiness, setCashBusiness] = useState<Business | null>(null)
  const [activePhoto, setActivePhoto] = useState<ReceiptPhoto | null>(null)
  const [detail, setDetail] = useState<string | null>(null)
  const [payRequest, setPayRequest] = useState<string | Order | null>(null)
  const [history, setHistory] = useState<Route[]>([])
  const audioRef = useRef<AudioContext | null>(null)
  const pushSyncUserRef = useRef('')
  const audioUnlocked = useRef(false)
  const [hideValues, setHideValues] = useState(() => {
    const hidden = sessionStorage.getItem('palatto-hide-values') === '1'
    setSensitiveValuesHidden(hidden)
    return hidden
  })
  const [notificationsSeen, setNotificationsSeen] = useState(() => localStorage.getItem(notificationsSeenKey) || '')
  const unreadNotifications = app.data.notifications.filter(item => !notificationsSeen || item.created_at > notificationsSeen).length
  const historyInitialized = useRef(false)

  useEffect(() => { setSensitiveValuesHidden(hideValues) }, [hideValues])

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setSystemDark(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  useLayoutEffect(() => {
    const previous = previousPage.current
    previousPage.current = page
    const skipMotion = skipPageMotion.current
    skipPageMotion.current = false
    if (resetPageScroll.current) {
      resetPageScroll.current = false
      window.scrollTo({ top: 0, behavior: 'instant' })
    }
    if (page === previous || skipMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const from = tabs.findIndex(tab => tab.id === previous)
    const to = tabs.findIndex(tab => tab.id === page)
    const offset = from >= 0 && to >= 0 ? `${to > from ? 9 : -9}px 0` : '0 5px'
    const transition = mainRef.current?.animate?.([
      { opacity: 0.78, translate: offset },
      { opacity: 1, translate: '0 0' },
    ], { duration: 175, easing: 'cubic-bezier(.23, 1, .32, 1)' })
    return () => transition?.cancel()
  }, [page, cashBusiness])

  useEffect(() => {
    document.documentElement.dataset.theme = appearance.theme
    document.documentElement.dataset.accent = appearance.accent
    localStorage.setItem('palatto:theme', appearance.theme)
    localStorage.setItem('palatto:accent', appearance.accent)
  }, [appearance])

  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', darkAppearance ? '#171512' : '#f7f2e9')
  }, [darkAppearance])

  useEffect(() => {
    const userId = app.profile?.id
    const publicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined
    if (!userId || localStorage.getItem(pushDisabledKey(userId)) === '1' || pushSyncUserRef.current === userId || !publicKey || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window) || Notification.permission !== 'granted') return
    pushSyncUserRef.current = userId
    let cancelled = false
    let retryTimer: number | undefined
    const synchronize = async () => {
      try {
        const registration = await navigator.serviceWorker.ready
        let subscription = await registration.pushManager.getSubscription()
        const hadLocalSubscription = Boolean(subscription)
        if (!subscription) subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeVapidKey(publicKey) })
        const status = await app.push({ action: 'subscription_status', endpoint: subscription.endpoint }) as { registered?: boolean }
        if (cancelled) return
        if (!status.registered && hadLocalSubscription) {
          await subscription.unsubscribe()
          subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeVapidKey(publicKey) })
        }
        const preferences = readNotificationPreferences(userId)
        if (!status.registered) await app.push({ action: 'subscribe', subscription: subscription.toJSON(), preferences })
        if (!cancelled) window.dispatchEvent(new Event('palatto:push-subscription-synced'))
      } catch (error) {
        console.warn('No se pudo sincronizar la suscripción push; se volverá a intentar.', error)
        if (!cancelled) retryTimer = window.setTimeout(() => { void synchronize() }, 60_000)
      }
    }
    void synchronize()
    return () => {
      cancelled = true
      window.clearTimeout(retryTimer)
      if (pushSyncUserRef.current === userId) pushSyncUserRef.current = ''
    }
  }, [app.profile?.id])

  useEffect(() => {
    let checking = false
    let checkingWorker = false
    const listeners = new AbortController()
    let registration: ServiceWorkerRegistration | null = null
    const showUpdate = () => { if (!listeners.signal.aborted) setUpdateAvailable(true) }
    const watchRegistration = (current: ServiceWorkerRegistration) => {
      if (registration === current) return
      registration = current
      if (current.waiting && navigator.serviceWorker.controller) {
        waitingWorkerRef.current = current.waiting
        showUpdate()
      }
      current.addEventListener('updatefound', () => {
        const installing = current.installing
        if (!installing) return
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            waitingWorkerRef.current = installing
            showUpdate()
          }
        }, { signal: listeners.signal })
      }, { signal: listeners.signal })
    }
    const checkWorker = async () => {
      if (checkingWorker || !navigator.serviceWorker) return
      checkingWorker = true
      try {
        const current = registration || await navigator.serviceWorker.getRegistration()
        if (!current || listeners.signal.aborted) return
        watchRegistration(current)
        await current.update()
      } catch {
        // The deployment check works even if the service worker is unavailable.
      } finally {
        checkingWorker = false
      }
    }
    const checkForUpdate = async () => {
      void checkWorker()
      if (checking) return
      checking = true
      const request = new AbortController()
      const timeout = window.setTimeout(() => request.abort(), 8000)
      try {
        const response = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store', signal: request.signal })
        if (response.ok) {
          const deployment = await response.json() as { version?: string }
          if (deployment.version && deployment.version !== __APP_BUILD_ID__) showUpdate()
        }
      } catch {
        // Keep the application usable while offline or while Vercel is unavailable.
      } finally {
        window.clearTimeout(timeout)
        checking = false
      }
    }
    void checkForUpdate()
    const interval = window.setInterval(() => { void checkForUpdate() }, 60_000)
    const onVisible = () => { if (document.visibilityState === 'visible') void checkForUpdate() }
    document.addEventListener('visibilitychange', onVisible, { signal: listeners.signal })
    window.addEventListener('pageshow', event => { if (event.persisted) void checkForUpdate() }, { signal: listeners.signal })
    return () => {
      listeners.abort()
      window.clearInterval(interval)
    }
  }, [])

  function applyAvailableUpdate() {
    if (app.busy || applyingUpdate.current) return
    applyingUpdate.current = true
    const worker = waitingWorkerRef.current
    if (worker?.state === 'installed') {
      const finish = () => {
        worker.removeEventListener('statechange', onStateChange)
        window.clearTimeout(timeout)
        reloadPage()
      }
      const onStateChange = () => {
        if (worker.state === 'activated' || worker.state === 'redundant') finish()
      }
      const timeout = window.setTimeout(finish, 2500)
      worker.addEventListener('statechange', onStateChange)
      try { worker.postMessage({ type: 'SKIP_WAITING' }) } catch { finish() }
      return
    }
    reloadPage()
  }

  const fiveMinuteAlerts = useRef(new Set<string>())
  useEffect(() => {
    if (!canKitchen(app.role)) return
    const check = () => {
      const now = Date.now()
      for (const order of app.data.orders) {
        if (order.delivered_at || order.prep_paused_at || order.status !== 'en_proceso' || !order.accepted_at || !order.ready_at || fiveMinuteAlerts.current.has(order.id)) continue
        const remaining = new Date(order.ready_at).getTime() - now
        if (remaining > 0 && remaining <= 5 * 60_000) {
          fiveMinuteAlerts.current.add(order.id)
          app.setNotice(`Pedido #${order.number}: faltan unos 5 minutos para que esté listo.`)
          if (document.visibilityState === 'visible' && audioRef.current?.state === 'running') {
            const context = audioRef.current
            ;[880, 1175, 880].forEach((frequency, index) => {
              const oscillator = context.createOscillator(); const gain = context.createGain(); const at = context.currentTime + index * .22
              oscillator.type = 'square'; oscillator.frequency.value = frequency
              gain.gain.setValueAtTime(.0001, at); gain.gain.exponentialRampToValueAtTime(.22, at + .015); gain.gain.setValueAtTime(.22, at + .13); gain.gain.exponentialRampToValueAtTime(.0001, at + .18)
              oscillator.connect(gain); gain.connect(context.destination); oscillator.start(at); oscillator.stop(at + .19)
            })
            if (typeof navigator.vibrate === 'function') navigator.vibrate([100, 70, 100])
          }
        }
      }
    }
    check()
    const timer = window.setInterval(check, 1000)
    return () => window.clearInterval(timer)
  }, [app.data.orders, app.role, app.setNotice])

  useEffect(() => {
    if (audioUnlocked.current) return
    const unlock = () => {
      if (!audioRef.current) audioRef.current = new AudioContext()
      if (audioRef.current.state === 'suspended') void audioRef.current.resume()
      audioUnlocked.current = true
    }
    window.addEventListener('pointerdown', unlock, { once: true })
    window.addEventListener('keydown', unlock, { once: true })
    return () => { window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock) }
  }, [])

  useEffect(() => {
    if (historyInitialized.current) return
    historyInitialized.current = true
    window.history.pushState({ palatto: true }, '', window.location.href)
    window.history.pushState({ palatto: true }, '', window.location.href)
  }, [])

  useEffect(() => {
    function onPopState() {
      if (consumeReceiptChooserBack()) return
      if (history.length) {
        const previous = history[history.length - 1]
        setHistory(current => current.slice(0, -1))
        setPage(previous.page)
        setCashBusiness(previous.page === 'cajas' ? (previous.cashBusiness ?? 'palatto') : null)
        setActivePhoto(previous.page === 'foto' ? (previous.photo ?? null) : null)
        setEditing(undefined)
        setPayRequest(null)
        app.setError('')
        return
      }

      const wantsHome = window.confirm('¿Quieres salir de Palatto? La aplicación permanecerá abierta en Inicio.')
      if (wantsHome) {
        setPage('pedidos')
        setCashBusiness(null)
        setActivePhoto(null)
        setEditing(undefined)
        setDetail(null)
        setPayRequest(null)
        app.setError('')
      }
      window.history.pushState({ palatto: true }, '', window.location.href)
    }

    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [app.setError, history])

  useEffect(() => {
    const onInstall = (event: Event) => { event.preventDefault(); setInstallPrompt(event) }
    const onInstalled = () => { setInstalled(true); setInstallPrompt(null) }
    if (window.matchMedia('(display-mode: standalone)').matches) setInstalled(true)
    void navigator.serviceWorker?.register('/sw.js').catch(() => undefined)
    window.addEventListener('beforeinstallprompt', onInstall)
    window.addEventListener('appinstalled', onInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', onInstall)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [])

  if (app.loading) return <AppLoading/>
  if (!app.profile) return <Login app={app}/>
  if (app.profile.must_change_password) return <PasswordChange app={app} mandatory/>

  const pending = app.data.orders.filter(order => !orderFinalized(order) && !orderKitchenReady(order)).length
  const pendingLabel = displayNumber(pending > 99 ? '99+' : pending)
  const activeTab = page === 'cajas' || page === 'bebidas' || page === 'resumen' ? 'pedidos' : page

  function pushCurrent() {
    setHistory(current => [...current, { page, cashBusiness, photo: activePhoto }])
    if (reuseReceiptChooserEntry()) window.history.replaceState({ palatto: true }, '', window.location.href)
    else window.history.pushState({ palatto: true }, '', window.location.href)
  }
  function go(next: Page, cash: Business | null = next === 'cajas' ? 'palatto' : null) {
    if (page !== next || cashBusiness !== cash) {
      resetPageScroll.current = true
      pushCurrent()
    }
    setPage(next)
    setCashBusiness(cash)
    setActivePhoto(null)
    setEditing(undefined)
    setPayRequest(null)
    app.setError('')
  }
  function openPhoto(photo: ReceiptPhoto) {
    pushCurrent()
    setActivePhoto(photo)
    setPage('foto')
    setCashBusiness(null)
    setEditing(undefined)
    setPayRequest(null)
    app.setError('')
  }
  function navigate(next: Page) {
    go(next)
  }
  function back() {
    window.history.back()
  }
  function edit(order: Order) {
    if (page !== 'nuevo') pushCurrent()
    setEditing(order)
    setPage('nuevo')
    setCashBusiness(null)
    setActivePhoto(null)
    app.setError('')
  }
  function finishOrder() {
    setEditing(undefined)
    setDetail(null)
    setPayRequest(null)
    setPage('pedidos')
    setCashBusiness(null)
    setActivePhoto(null)
    setHistory([])
    app.setError('')
  }
  function paySaved(order: string | Order) {
    setEditing(undefined)
    setDetail(null)
    setPage('pedidos')
    setCashBusiness(null)
    setActivePhoto(null)
    setHistory([])
    setPayRequest(order)
    app.setError('')
  }
  function openOrder(id: string) {
    setDetail(id)
    go('pedidos')
  }
  function openNotifications() {
    const seen = new Date().toISOString()
    localStorage.setItem(notificationsSeenKey, seen)
    setNotificationsSeen(seen)
    go('notificaciones')
  }
  function toggleNotifications() {
    if (page === 'notificaciones') { back(); return }
    openNotifications()
  }

  return <div className={`app-shell ${hideValues ? 'privacy-values-hidden' : ''}`} data-appearance={darkAppearance ? 'dark' : 'light'}>
    <header className="app-bar">
      <button className="app-brand" onClick={() => navigate('pedidos')} aria-label="Ir a inicio">
        <img src="/palatto-logo-small.png" alt=""/>
        <span><strong>Palatto</strong></span>
      </button>
      <div className="app-bar-right">
        {pending > 0 && page !== 'pedidos' && <span className="pending-dot" aria-label={`${pending} pedidos en proceso`}>{pendingLabel}</span>}
        <button className="privacy-toggle" type="button" aria-label={hideValues ? 'Mostrar valores numéricos' : 'Ocultar valores numéricos'} aria-pressed={hideValues} title={hideValues ? 'Mostrar valores' : 'Ocultar valores'} onClick={() => {
          const next = !hideValues
          sessionStorage.setItem('palatto-hide-values', next ? '1' : '0')
          setSensitiveValuesHidden(next)
          setHideValues(next)
        }}>{hideValues ? <Eye size={19}/> : <EyeOff size={19}/>}</button>
        <button className="notification-button" onClick={toggleNotifications} aria-label={page === 'notificaciones' ? 'Cerrar notificaciones' : unreadNotifications ? `Notificaciones, ${unreadNotifications} sin leer` : 'Notificaciones'} aria-pressed={page === 'notificaciones'}>
          <Bell size={19}/>
          {unreadNotifications > 0 && <i className="notification-badge">{displayNumber(unreadNotifications > 9 ? '9+' : unreadNotifications)}</i>}
        </button>
        <button type="button" className="theme-toggle" aria-label="Modo oscuro" aria-pressed={darkAppearance}
          title={darkAppearance ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
          onClick={() => setAppearance(current => ({ ...current, theme: darkAppearance ? 'light' : 'dark' }))}>
          <Sun size={19} className="theme-toggle-sun" aria-hidden="true"/>
          <Moon size={19} className="theme-toggle-moon" aria-hidden="true"/>
        </button>
        <button className="avatar-button" onClick={() => navigate('cuenta')} aria-label="Tu cuenta y ajustes">
          {app.profile.avatar_path ? <img src={app.profilePhotoUrl(app.profile.avatar_path)} alt=""/> : app.profile.name.slice(0, 1)}
        </button>
      </div>
    </header>

    {updateAvailable && <button type="button" className="app-update-banner" disabled={app.busy} onClick={applyAvailableUpdate} aria-live="polite">
      <RefreshCw size={17} aria-hidden="true"/><span><strong>Nueva actualización disponible</strong><small>Toca para recargar Palatto</small></span><ArrowRight size={17} aria-hidden="true"/>
    </button>}

    <main ref={mainRef} data-page={page} className={`app-main ${page === 'nuevo' ? 'app-main-flush' : ''}`}>
      {app.error && <div className="alert alert-error global-alert" role="alert">
        <span>{app.error}</span>
        <button className="icon-button icon-sm" onClick={() => app.setError('')} aria-label="Cerrar aviso"><X size={16}/></button>
      </div>}

      {page === 'pedidos' && <>
        <Home app={app} detail={detail} setDetail={setDetail} payRequest={payRequest} payHandled={() => setPayRequest(null)} onNew={() => navigate('nuevo')} onDrinks={() => navigate('bebidas')} onSummary={() => navigate('resumen')} onCash={business => go('cajas', business)} onEdit={edit} openPhoto={openPhoto}/>

      </>}
      {page !== 'pedidos' && page !== 'cuenta' && !app.dataReady
        ? <section className="form-stack">
            <button type="button" className="back-button" onClick={() => go('pedidos')}><ChevronLeft size={20}/>Volver a Pedidos</button>
            <InitialDataStatus app={app}/>
          </section>
        : <>
      {page === 'resumen' && <DailySummary app={app} onOrder={openOrder} openPhoto={openPhoto}/>}
      {page === 'bebidas' && <DrinksSalesPage app={app} back={back}/>}
      {page === 'notificaciones' && <Notifications app={app} back={back} onOrder={openOrder}/>}
      {(page === 'reportes' || page === 'insumos') && <Suspense fallback={<p className="page-loading" role="status">Cargando…</p>}>
        {page === 'reportes' ? <Reports app={app}/> : <Inventory app={app} inventory={inventory} openPhoto={openPhoto}/>}
      </Suspense>}
      {page === 'nuevo' && canTakeOrders(app.role) && <OrderEditor key={editing?.id || 'new'} app={app} order={editing} back={back} done={finishOrder} pay={paySaved}/>}
      {page === 'cajas' && cashBusiness
        ? cashBusiness === 'carreta' ? <DrinksSalesPage app={app} back={back}/> : <Cash app={app} hideAmounts={hideValues} back={back} onSummary={() => navigate('resumen')} onOrder={openOrder} openPhoto={openPhoto}/>
        : null}
      {page === 'foto' && activePhoto && <ReceiptPage key={activePhoto.path} app={app} photo={activePhoto} back={back}/>}
      {page === 'menu' && <Menu app={app}/>}
      {page === 'equipo' && app.role === 'superadmin' && <Team app={app}/>}
      {page === 'cuenta' && <AccountPage app={app} installPrompt={installPrompt} installed={installed} navigate={navigate} appearance={appearance} onAppearanceChange={(key, value) => setAppearance(current => ({ ...current, [key]: value }))} onInstall={async () => {
        if (!installPrompt) return
        const prompt = installPrompt as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
        await prompt.prompt()
        if ((await prompt.userChoice).outcome === 'accepted') setInstallPrompt(null)
      }}/>}
      </>}
    </main>

    {page !== 'nuevo' && page !== 'cuenta' && page !== 'foto' && <nav className="tabbar" aria-label="Navegación principal">
      {tabs.map(tab => <button key={tab.id} type="button"
        className={`tab ${activeTab === tab.id ? 'active' : ''} ${tab.id === 'nuevo' ? 'tab-new' : ''}`}
        aria-current={activeTab === tab.id ? 'page' : undefined}
        onPointerEnter={'preload' in tab ? () => void tab.preload().catch(() => undefined) : undefined}
        onFocus={'preload' in tab ? () => void tab.preload().catch(() => undefined) : undefined}
        onClick={event => {
          if (tab.id !== page && event.detail === 0) skipPageMotion.current = true
          navigate(tab.id)
        }}>
        <span className="tab-icon"><tab.icon size={tab.id === 'nuevo' ? 26 : 23} strokeWidth={1.85} aria-hidden="true"/>
          {tab.id === 'pedidos' && pending > 0 && <i className="tab-badge">{pendingLabel}</i>}
        </span>
        <span className="tab-label">{tab.label}</span>
      </button>)}
    </nav>}

    <div className="toast-stack" role="status" aria-live="polite">
      {app.notices.map(item => <div className="toast" key={item.id}>
        <span className="toast-icon"><CheckCheck size={19}/></span>
        <span className="toast-copy"><strong>Listo</strong><span>{item.message}</span></span>
        <button className="toast-close" type="button" aria-label="Cerrar notificación" onClick={() => app.dismissNotice(item.id)}><X size={17}/></button>
      </div>)}
    </div>

  </div>
}

/* ---------------------------------------------------------------- Inicio */

function HistoryGroupPicker({ value, change }: { value: HistoryGrouping; change: (value: HistoryGrouping) => void }) {
  return <div className="segmented" role="group" aria-label="Agrupar historial">
    <button type="button" className={value === 'day' ? 'active' : ''} aria-pressed={value === 'day'} onClick={() => change('day')}>Por día</button>
    <button type="button" className={value === 'week' ? 'active' : ''} aria-pressed={value === 'week'} onClick={() => change('week')}>Por semana</button>
  </div>
}

function InitialDataStatus({ app, message = 'Cargando datos…' }: { app: Restaurant; message?: string }) {
  return <div className="page-loading" role="status">
    {app.dataFailed ? <button type="button" className="btn btn-ghost" onClick={app.retryData}><RefreshCw size={16}/>Reintentar carga</button> : message}
  </div>
}

function Home({ app, detail, setDetail, payRequest, payHandled, onNew, onDrinks, onSummary, onCash, onEdit, openPhoto }: { app: Restaurant; detail: string | null; setDetail: (id: string | null) => void; payRequest: string | Order | null; payHandled: () => void; onNew: () => void; onDrinks: () => void; onSummary: () => void; onCash: (business: Business) => void; onEdit: (order: Order) => void; openPhoto: (photo: ReceiptPhoto) => void }) {
  const pendingPickupOrders = usePendingPickupOrders(app.dataReady && canKitchen(app.role))
  const [filter, setFilter] = useState<'activos' | 'completados'>('activos')
  const [search, setSearch] = useState('')
  const [visibleLimit, setVisibleLimit] = useState(50)
  const [payment, setPayment] = useState<{ order: Order; split: boolean } | null>(null)
  const [confirmingDelivery, setConfirmingDelivery] = useState<Order | null>(null)
  const [whatsappOrder, setWhatsAppOrder] = useState<PickupShareOrder | null>(null)

  const orderGroups = useMemo(() => {
    const active = app.data.orders.filter(order => !orderFinalized(order)).sort((a, b) => (b.reopened_at || b.created_at).localeCompare(a.reopened_at || a.created_at))
    const delivered = app.data.orders.filter(orderFinalized).sort((a, b) => (b.delivered_at || b.paid_at || b.created_at).localeCompare(a.delivered_at || a.paid_at || a.created_at))
    return { activos: active, completados: delivered }
  }, [app.data.orders])
  const orders = orderGroups[filter].filter(order => {
    return `${order.number} ${order.customer}`.toLowerCase().includes(search.toLowerCase())
  })
  const visibleOrders = orders.slice(0, visibleLimit)
  const latestPaymentOrder = app.data.orders.find(order => order.id === payment?.order.id)
  const paymentOrder = payment && (!latestPaymentOrder || latestPaymentOrder.version < payment.order.version) ? payment.order : latestPaymentOrder
  const detailOrder = app.data.orders.find(order => order.id === detail)

  useEffect(() => {
    if (!payRequest) return
    const order = typeof payRequest === 'string' ? app.data.orders.find(item => item.id === payRequest) : payRequest
    if (order) {
      setPayment({ order, split: false })
      payHandled()
    }
  }, [payRequest, app.data.orders, payHandled])

  return <>
    <div className="page-head">
      <div><p className="eyebrow">{today()}</p><h1>Pedidos</h1></div>
      {canTakeOrders(app.role) && <button className="home-new" onClick={onNew} aria-label="Nuevo pedido"><Plus size={20}/></button>}
    </div>

    {app.dataReady || app.initialCashBalances ? <SalesHero app={app} onDrinks={onDrinks} onSummary={onSummary} onCash={onCash}/>
      : <InitialDataStatus app={app} message="Cargando saldo de Caja e historial…"/>}
    <div className="toolbar">
      <div className="segmented" role="group" aria-label="Filtrar pedidos">
        {([['activos', 'En proceso'], ['completados', 'Finalizados']] as const).map(([id, label]) =>
          <button key={id} className={filter === id ? 'active' : ''} aria-pressed={filter === id} onClick={() => { setVisibleLimit(50); setFilter(id) }}>{label}</button>)}
      </div>
      <label className="search">
        <Search size={18} aria-hidden="true"/>
        <input aria-label="Buscar pedido" placeholder="Buscar por número o nombre" value={search} onChange={event => { setVisibleLimit(50); setSearch(event.target.value) }}/>
      </label>
    </div>

    {!app.dataReady && filter === 'completados' ? <InitialDataStatus app={app} message="Cargando pedidos entregados…"/> : !orders.length
      ? <Empty title={search ? 'No encontramos ese pedido' : filter === 'completados' ? 'Aún no hay pedidos finalizados' : 'No hay pedidos en proceso'}
          action={!search && filter === 'activos' && canTakeOrders(app.role) ? <button className="btn btn-primary" onClick={onNew}><Plus size={18}/>Tomar un pedido</button> : undefined}>
          {search ? 'Prueba con otro nombre o número.' : 'Cuando alguien pida algo, aparecerá aquí.'}
        </Empty>
      : <><OrderList orders={visibleOrders} pendingPickupOrders={pendingPickupOrders} historyGrouping={filter === 'completados' ? 'day' : undefined} canPay={app.dataReady && canTakeOrders(app.role)} payments={app.data.order_payments} movements={app.data.movements} profiles={app.data.profiles} audits={app.data.audits} photoUrl={app.profilePhotoUrl} sharePickup={app.dataReady ? setWhatsAppOrder : undefined} markReady={app.dataReady && canKitchen(app.role) ? order => { app.setError(''); void app.advanceKitchenOrder(order) } : undefined} deliver={order => {
        app.setError('')
        setConfirmingDelivery(order)
      }} open={order => { app.setError(''); setDetail(order.id) }} pay={order => { app.setError(''); setPayment({ order, split: false }) }} openPhoto={openPhoto} downloadPhoto={(path, filename) => void app.downloadReceipt(path, filename)}/>{visibleOrders.length < orders.length && <button className="btn btn-ghost btn-block load-more-orders" type="button" onClick={() => setVisibleLimit(limit => limit + 50)}>Cargar más pedidos ({displayNumber(orders.length - visibleOrders.length)} restantes)</button>}</>}

    {detailOrder && !app.dataReady && <Modal title={`Pedido #${number(detailOrder.number)}`} close={() => setDetail(null)}>
      <InitialDataStatus app={app} message="Cargando los detalles del pedido…"/>
    </Modal>}
    {app.dataReady && detailOrder && <OrderDetail app={app} order={detailOrder} close={() => setDetail(null)}
      onReopened={() => { setFilter('activos'); setVisibleLimit(50) }}
      pay={() => { setDetail(null); setPayment({ order: detailOrder, split: false }) }}
      split={() => { setDetail(null); setPayment({ order: detailOrder, split: true }) }}
      edit={() => onEdit(detailOrder)}
      sharePickup={() => { if (orderHasPickup(detailOrder)) setWhatsAppOrder(detailOrder); else void sharePickupCode(app, detailOrder) }}
      showReceipt={(path, title, fileName) => openPhoto({
        path,
        title: title || `Pedido #${number(detailOrder.number)}`,
        subtitle: `${detailOrder.customer} · ${money(orderTotal(detailOrder))}`,
        name: fileName || receiptName(path, `comprobante-pedido-${detailOrder.number}`),
      })}/>}

    {whatsappOrder && <PickupWhatsAppShare app={app} order={whatsappOrder} close={() => setWhatsAppOrder(null)}/>}
    {paymentOrder && <Payment key={`${paymentOrder.id}-${paymentOrder.version}`} app={app} order={paymentOrder} initialSplit={payment?.split || false} close={() => setPayment(null)}
      view={() => { setPayment(null); setDetail(paymentOrder.id) }}/>}

    {confirmingDelivery && <Modal title={`Entregar pedido #${number(confirmingDelivery.number)}`} close={() => setConfirmingDelivery(null)}>
      <div className="delivery-confirm">
        <p>Confirma la entrega a <strong>{confirmingDelivery.customer}</strong>.</p>
        <p>El pedido dejará de aparecer en En proceso.</p>
        <div className="delivery-confirm-actions">
          <button className="btn btn-ghost btn-block" type="button" onClick={() => setConfirmingDelivery(null)}>Cancelar</button>
          <button className="btn btn-primary btn-block" type="button" disabled={app.busy} onClick={async () => {
            if (confirmingDelivery.paid && await app.deliverOrder(confirmingDelivery)) setConfirmingDelivery(null)
          }}>Sí, entregar<CheckCheck size={18}/></button>
        </div>
      </div>
    </Modal>}
  </>
}

function TimeWheel({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (value: number) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { if (ref.current) ref.current.scrollTop = value * 48 }, [max])
  function readScroll() {
    if (!ref.current) return
    const next = Math.max(0, Math.min(max, Math.round(ref.current.scrollTop / 48)))
    if (next !== value) onChange(next)
  }
  function move(delta: number) {
    const next = Math.max(0, Math.min(max, value + delta))
    onChange(next)
    ref.current?.scrollTo({ top: next * 48, behavior: 'instant' })
  }
  return <div className="time-wheel-field">
    <span>{label}</span>
    <div ref={ref} className="time-wheel" role="spinbutton" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} tabIndex={0}
      onScroll={readScroll} onKeyDown={event => { if(event.key==='ArrowUp'||event.key==='ArrowRight'){event.preventDefault();move(1)} if(event.key==='ArrowDown'||event.key==='ArrowLeft'){event.preventDefault();move(-1)} }}>
      <div className="time-wheel-spacer"/>
      {Array.from({ length: max + 1 }, (_, index) => <div className={`time-wheel-option ${value === index ? 'selected' : ''}`} key={index} aria-hidden="true" onClick={() => { ref.current?.scrollTo({ top: index * 48, behavior: 'instant' }); onChange(index) }}>{String(index).padStart(2,'0')}</div>)}
      <div className="time-wheel-spacer"/>
    </div>
  </div>
}

function DrinksSalesPage({ app, back }: { app: Restaurant; back: () => void }) {
  const [confirmation, setConfirmation] = useState<number | null>(null)
  const [balanceDraft, setBalanceDraft] = useState<{ value: string; revision: number } | null>(null)
  const [withdrawal, setWithdrawal] = useState<{ reference: string; value: string; revision: number } | null>(null)
  const [counter, setCounter] = useState<DrinkCount | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [reload, setReload] = useState(0)
  const { loadDrinkCount } = app
  useEffect(() => {
    let active = true
    void loadDrinkCount().then(result => {
      if (!active) return
      setCounter(current => current && current.revision > result.revision ? current : result)
      setLoadError(false)
    }).catch(() => { if (active) setLoadError(true) })
    return () => { active = false }
  }, [loadDrinkCount, app.data.movements, app.data.order_payments, app.data.orders, reload])

  const draftAmount = balanceDraft?.value.trim() ? cents(balanceDraft.value) : NaN
  const withdrawalAmount = cents(withdrawal?.value ?? '')
  const canWithdraw = Boolean(withdrawal && counter && !loadError && withdrawal.revision === counter.revision
    && Number.isSafeInteger(withdrawalAmount) && withdrawalAmount > 0 && withdrawalAmount <= counter.total)
  const canReset = canMenu(app.role)

  async function saveCounter(revision: number, total: number | null) {
    const result = await app.updateDrinkCount(revision, total)
    if (!result) {
      setReload(current => current + 1)
      return
    }
    setCounter(result)
    setBalanceDraft(null)
    setConfirmation(null)
  }

  return <div className="drinks-page">
    <header className="drinks-header">
      <button type="button" className="back-button" onClick={back}><ChevronLeft size={20} aria-hidden="true"/>Volver</button>
      <div className="drinks-title"><h1>Aguas y colas</h1><span><Coffee size={24} aria-hidden="true"/></span></div>
    </header>
    {loadError && <div className="alert alert-error" role="alert">
      <span>No se pudo actualizar el conteo de Colas.</span>
      <button type="button" className="link-button" onClick={() => setReload(current => current + 1)}>Reintentar</button>
    </div>}
    {!counter && !loadError && <p className="page-loading" role="status">Cargando el conteo de Colas…</p>}
    {counter && <div className="drinks-overview">
      <section className="drinks-panel drinks-panel-sales" aria-labelledby="drinks-sales-title">
        <header><div><h2 id="drinks-sales-title">Conteo actual</h2><strong>{money(counter.cash + counter.transfer)}</strong></div><BarChart3 size={21} aria-hidden="true"/></header>
        <PaymentBreakdown amounts={{ efectivo: counter.cash, transferencia: counter.transfer }}/>
        {(counter.reset_at || canReset) && <footer>
          {counter.reset_at && <small>Desde el {dateTime(counter.reset_at)}</small>}
          {canReset && <button type="button" className="btn btn-ghost" disabled={loadError || app.busy || (!counter.cash && !counter.transfer)}
            onClick={() => { app.setError(''); setConfirmation(counter.revision) }}><History size={16} aria-hidden="true"/>Reiniciar conteo</button>}
        </footer>}
      </section>
      <section className="drinks-panel" aria-labelledby="drinks-balance-title">
        <header><div><h2 id="drinks-balance-title">Total acumulado de Colas</h2><strong>{money(counter.total)}</strong></div><Coffee size={21} aria-hidden="true"/></header>
        <footer>
          {counter.last_added !== null && <small>Saldo recién agregado <strong>{money(counter.last_added)}</strong></small>}
          {canReset && <div className="drinks-fund-actions">
            <button type="button" className="btn btn-ghost" disabled={loadError || app.busy}
              onClick={() => { app.setError(''); setBalanceDraft({ value: (counter.total / 100).toFixed(2), revision: counter.revision }) }}><Pencil size={16} aria-hidden="true"/>Editar acumulado</button>
            <button type="button" className="btn btn-primary" disabled={loadError || app.busy || counter.total <= 0}
              onClick={() => { app.setError(''); setWithdrawal({ reference: crypto.randomUUID(), value: '', revision: counter.revision }) }}><ArrowDownLeft size={17} aria-hidden="true"/>Retirar fondos</button>
          </div>}
        </footer>
      </section>
    </div>}
    {balanceDraft !== null && <Modal title="Editar acumulado de Colas" close={() => { if (!app.busy) setBalanceDraft(null) }}>
      <form className="form-stack" onSubmit={async event => {
        event.preventDefault()
        if (!Number.isSafeInteger(draftAmount) || draftAmount < 0 || app.busy) return
        await saveCounter(balanceDraft.revision, draftAmount)
      }}>
        <label>Total acumulado ($)<input type="number" min="0" step="0.01" max="1000000" required value={balanceDraft.value} onChange={event => setBalanceDraft({ ...balanceDraft, value: event.target.value })}/></label>
        {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
        <button className="btn btn-primary btn-block" disabled={app.busy || counter?.revision !== balanceDraft.revision || !Number.isSafeInteger(draftAmount) || draftAmount < 0}>Guardar acumulado</button>
      </form>
    </Modal>}
    {withdrawal && counter && <Modal title="Retirar fondos de Colas" close={() => { if (!app.busy) setWithdrawal(null) }}>
      <form className="form-stack" onSubmit={async event => {
        event.preventDefault()
        if (!canWithdraw || app.busy) return
        const result = await app.withdrawDrinkFunds(withdrawal.reference, withdrawal.revision, withdrawalAmount)
        if (!result) {
          setReload(current => current + 1)
          return
        }
        setCounter(current => current && current.revision > result.revision ? current : result)
        setWithdrawal(null)
      }}>
        <div className="split-total"><span>Acumulado disponible</span><strong>{money(counter.total)}</strong></div>
        <label>Importe a retirar ($)<input type="number" inputMode="decimal" min="0.01" max={counter.total / 100} step="0.01"
          required autoFocus placeholder="0.00" value={withdrawal.value} disabled={app.busy} onChange={event => {
            setWithdrawal({ ...withdrawal, value: event.target.value, reference: crypto.randomUUID() })
          }}/></label>
        {withdrawal.revision !== counter.revision && !app.error && <p role="status">El acumulado cambió. Vuelve a abrir el retiro.</p>}
        {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
        <button className="btn btn-primary btn-lg btn-block" disabled={!canWithdraw || app.busy}>
          {app.busy ? 'Registrando…' : 'Confirmar retiro'}<Check size={18} aria-hidden="true"/>
        </button>
      </form>
    </Modal>}
    {confirmation !== null && counter && <Modal title="Reiniciar conteo" close={() => { if (!app.busy) setConfirmation(null) }}>
      <div className="form-stack">
        <p>Se sumarán <strong>{money(counter.cash + counter.transfer)}</strong> al total de Colas y el conteo actual volverá a cero.</p>
        {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
        {confirmation !== counter.revision && !app.error && <p role="status">El conteo cambió. Vuelve a abrir la confirmación.</p>}
        <button className="btn btn-primary btn-block btn-lg" disabled={app.busy || confirmation !== counter.revision}
          onClick={() => void saveCounter(confirmation, null)}>{app.busy ? 'Reiniciando…' : 'Sumar y reiniciar'}<Check size={18}/></button>
        <button className="btn btn-ghost btn-block" disabled={app.busy} onClick={() => setConfirmation(null)}>Cancelar</button>
      </div>
    </Modal>}
  </div>
}

function SalesHero({ app, onDrinks, onSummary, onCash }: { app: Restaurant; onDrinks: () => void; onSummary: () => void; onCash: (business: Business) => void }) {
  const balances = app.initialCashBalances ?? app.data.movements.reduce((totals, movement) => {
    if (movement.business === 'palatto') totals[movement.method] += movement.amount
    return totals
  }, { efectivo: 0, transferencia: 0 })
  const balance = balances.efectivo + balances.transferencia
  const totalLabel = money(balance)
  const cashLabel = money(balances.efectivo)
  const transferLabel = money(balances.transferencia)

  return <section className="sales-hero" aria-label="Saldo de caja">
    <button type="button" className="hero-balance" onClick={() => onCash('palatto')}
      aria-label={`Abrir Caja. Saldo total ${totalLabel}. Efectivo ${cashLabel}. Banco Pichincha ${transferLabel}.`}>
      <span className="hero-caption">Saldo total</span>
      <strong className="hero-amount">{totalLabel}</strong>
      <span className="sales-hero-methods">
        <span><PaymentMethodIcon method="efectivo"/><strong>{cashLabel}</strong></span>
        <span><PaymentMethodIcon method="transferencia"/><strong>{transferLabel}</strong></span>
      </span>
    </button>
    <div className="sales-hero-links">
      <button type="button" className="hero-link" onClick={onSummary}><BarChart3 size={17} aria-hidden="true"/>Resumen del día</button>
      <button type="button" className="hero-link" onClick={onDrinks}><Coffee size={17} aria-hidden="true"/>Colas</button>
    </div>
  </section>
}

function OrderDetail({ app, order, close, pay, split, edit, onReopened, sharePickup, showReceipt }: { app: Restaurant; order: Order; close: () => void; pay: () => void; split: () => void; edit: () => void; onReopened: () => void; sharePickup: () => void; showReceipt: (path: string, title?: string, fileName?: string) => void }) {
  const [sendingReminder, setSendingReminder] = useState(false)
  const [reminderMessage, setReminderMessage] = useState('')
  async function resendReadyReminder() {
    setSendingReminder(true)
    setReminderMessage('')
    try {
      const result = await app.resendPickupReady(order.id)
      setReminderMessage(result.sent ? 'Aviso enviado al servicio de notificaciones.'
        : result.pushError || result.attempted ? 'El aviso está en el seguimiento. No se pudo enviar la notificación push.'
        : 'El aviso está en el seguimiento. El cliente aún no activó las notificaciones push en su navegador.')
    } catch (error) {
      const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : ''
      setReminderMessage(message.startsWith('El pedido debe estar listo') ? message : 'No se pudo reenviar el aviso. Inténtalo de nuevo.')
    } finally {
      setSendingReminder(false)
    }
  }
  const [extending, setExtending] = useState(false)
  const [customTime, setCustomTime] = useState(false)
  const [extraMinutes, setExtraMinutes] = useState('5')
  const minutes = Number(extraMinutes)
  const validMinutes = Number.isInteger(minutes) && minutes >= 1 && minutes <= 120
  const pickup = orderHasPickup(order)
  const ready = orderKitchenReady(order)
  const finalized = orderFinalized(order)
  const reopened = isReopenedOrderInProcess(order)
  const canExtend = canMenu(app.role) && !finalized && !order.prep_paused_at
    && order.accepted_at && order.ready_at
  const [confirming, setConfirming] = useState(false)
  const [changingMethod, setChangingMethod] = useState(false)
  const [deliveryConfirming, setDeliveryConfirming] = useState(false)
  const [reopenMinutes, setReopenMinutes] = useState<string | null>(null)
  const [reason, setReason] = useState('Pedido cancelado')
  const owed = orderTotal(order)
  const payments = useMemo(() => app.data.order_payments.filter(payment => payment.order_id === order.id)
    .sort((a, b) => a.created_at.localeCompare(b.created_at)), [app.data.order_payments, order.id])
  const paid = payments.reduce((sum, payment) => sum + payment.amount, 0)
  const canDelete = order.paid ? canCash(app.role, 'palatto') : !payments.length && canTakeOrders(app.role)
  const remaining = Math.max(0, owed - paid)
  const paidMethods = Array.from(new Set(payments.length ? payments.map(payment => payment.method) : order.method ? [order.method] : []))
  const linkedMovements = app.data.movements.filter(movement => movement.order_id === order.id)
  const orderMovements = linkedMovements.filter(movement => isOrderCharge(movement) || isOrderAmountCorrection(movement))
  const corrected = correctedOrderPayments(linkedMovements).get(order.id)
  const methodsForOrder = corrected
    ? (['efectivo', 'transferencia'] as const).filter(method => corrected[method] !== 0)
    : Array.from(new Set([...paidMethods, ...orderMovements.map(movement => movement.method)]))
  const creator = app.data.profiles.find(person => person.id === order.created_by)

  const { prefetchReceipts } = app
  async function addTime(value: number) {
    if (!app.busy && await app.extendKitchenQueue(order, value)) setExtending(false)
  }
  useEffect(() => {
    const paths = [order.receipt, ...payments.map(payment => payment.receipt)].filter((value): value is string => Boolean(value))
    if (paths.length) void prefetchReceipts(paths)
  }, [order.receipt, payments, prefetchReceipts])
  return <Modal title={changingMethod ? 'Cambiar medio de pago' : `Pedido #${number(order.number)}`}
    close={() => {
      if (changingMethod || reopenMinutes !== null) {
        if (!app.busy) {
          setChangingMethod(false)
          setReopenMinutes(null)
        }
      } else close()
    }} page>
    <div className="dialog-body">
    {changingMethod
      ? <ChangePaymentMethod app={app} order={order} methods={methodsForOrder} close={() => setChangingMethod(false)}/>
      : reopenMinutes !== null
      ? <form className="form-stack delivery-confirm" onSubmit={async event => {
          event.preventDefault()
          if (await app.reopenOrder(order, Number(reopenMinutes))) {
            setReopenMinutes(null)
            onReopened()
          }
        }}>
          <h3>Volver a en proceso</h3>
          {order.paid && <p>El pedido seguirá pagado por {money(owed)} y conservará su registro en Caja.</p>}
          <label>Nuevo tiempo de preparación (minutos)<input type="number" inputMode="numeric" min="1" max="120" step="1"
            required value={reopenMinutes} disabled={app.busy} onChange={event => setReopenMinutes(event.target.value)}/></label>
          {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
          <div className="delivery-confirm-actions">
            <button className="btn btn-ghost btn-block" type="button" disabled={app.busy} onClick={() => setReopenMinutes(null)}>Cancelar</button>
            <button className="btn btn-primary btn-block" type="submit" disabled={app.busy}>{app.busy ? 'Reabriendo…' : 'Reabrir pedido'}</button>
          </div>
        </form>
      : deliveryConfirming
      ? <div className="form-stack delivery-confirm">
          <p>¿Confirmas que entregaste el pedido de <strong>{order.customer}</strong>?</p>
          <p>Después de confirmar, el pedido pasará a Finalizados.</p>
          <div className="delivery-confirm-actions">
            <button className="btn btn-ghost btn-block" type="button" onClick={() => setDeliveryConfirming(false)}>Cancelar</button>
            <button className="btn btn-primary btn-block" type="button" disabled={app.busy} onClick={async () => { if (await app.deliverOrder(order)) close() }}>Sí, entregar<CheckCheck size={18}/></button>
          </div>
        </div>
      : confirming
      ? <div className="form-stack">
          <div className="alert alert-danger">
            <Trash2 size={20}/>
            <div><strong>Se eliminará el pedido #{number(order.number)}</strong>
              <p>{order.paid ? 'Caja registrará la reversión del importe cobrado en cada medio de pago.' : 'Esta acción no se puede deshacer.'}</p>
            </div>
          </div>
          <label>Motivo<input value={reason} onChange={event => setReason(event.target.value)} maxLength={300} minLength={3} required/></label>
          {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
          <button className="btn btn-danger btn-block btn-lg" disabled={app.busy || reason.trim().length < 3}
            onClick={async () => { if (await app.deleteOrder(order, reason)) close() }}>
            <Trash2 size={18}/>{app.busy ? 'Eliminando…' : 'Sí, eliminar pedido'}
          </button>
          <button className="btn btn-ghost btn-block" disabled={app.busy} onClick={() => setConfirming(false)}>Volver</button>
        </div>
      : <>
          <div className="detail-head">
            <div>
              <strong>{order.customer}</strong>
              <small>{dateTime(order.created_at)} · {orderService(order)}</small>
            </div>
            <span className={`chip ${finalized || ready ? 'chip-done' : 'chip-live'}`}><i aria-hidden="true"/>{finalized ? pickup ? 'Entregado' : 'Cobrado' : ready ? pickup ? 'Listo' : 'Por cobrar' : order.paid ? 'Pagado · En preparación' : 'En proceso'}</span>
          </div>
          {reopened && <PrepClock order={order}/>}
          {creator && <div className="actor-line"><span className="actor-avatar">{creator.avatar_path ? <img src={app.profilePhotoUrl(creator.avatar_path)} alt=""/> : creator.name.slice(0,1)}</span>Creado por <strong>{creator.name}</strong></div>}
          <div className="detail-actions detail-primary-actions">
            {!order.paid && canTakeOrders(app.role) && (payments.length
              ? <button className="btn btn-money btn-lg btn-block" disabled={app.busy} onClick={split}><Users size={19}/>Cobrar el resto · {money(remaining)}</button>
              : <>
                  <button className="btn btn-money btn-lg btn-block" disabled={app.busy} onClick={pay}><Banknote size={19}/>Cobrar {money(owed)}</button>
                  <button className="btn btn-ghost btn-block" onClick={split}><Users size={17}/>Dividir cuenta</button>
                </>)}
            {pickup && order.paid && !finalized && ready && canTakeOrders(app.role) && <button className="btn btn-primary btn-lg btn-block" disabled={app.busy} onClick={() => setDeliveryConfirming(true)}><CheckCheck size={19}/>Entregar</button>}
            {!finalized && !ready && canKitchen(app.role) && <button className="btn btn-ghost btn-block" type="button"
              disabled={app.busy || Boolean(order.prep_paused_at)} onClick={() => void app.advanceKitchenOrder(order)}><CheckCheck size={18}/>Marcar listo</button>}
            {canExtend && <button className="btn btn-ghost btn-block" type="button" disabled={app.busy}
              onClick={() => { app.setError(''); setCustomTime(false); setExtraMinutes('5'); setExtending(true) }}><Plus size={18}/>Aumentar tiempo</button>}
            {finalized && canCash(app.role, 'palatto') && <button className="btn btn-ghost btn-block" type="button" disabled={app.busy}
              onClick={() => { app.setError(''); setReopenMinutes('10') }}><RotateCcw size={18} aria-hidden="true"/>Volver a en proceso</button>}
          </div>
          <ul className="detail-items">
            {order.items.map(item => <li key={item.product_id}>
              <span>
                <b>{displayNumber(item.quantity)}</b> {item.name}
                <small>
                  {itemIsDrink(item) ? 'Agua o cola' : 'Comida'}
                  {!!item.takeaway_quantity && ` · ${displayNumber(item.takeaway_quantity)} para llevar`}
                </small>
              </span>
              <span>{money(itemTotal(item))}</span>
            </li>)}
          </ul>

          {canKitchen(app.role) && <KitchenAdditions orderId={order.id}/>}
          {order.notes && <p className="detail-note">{order.notes}</p>}

          {!!order.adjustment && <>
            <div className="detail-total"><span>Subtotal de productos</span><strong>{money(total(order.items))}</strong></div>
            <div className="detail-total"><span>Ajuste del pedido</span><strong>{order.adjustment > 0 ? '+' : ''}{money(order.adjustment)}</strong></div>
          </>}
          <div className="detail-total"><span>Total del pedido</span><strong>{money(owed)}</strong></div>

          {(corrected || order.mixed_payment || orderMovements.some(isOrderAmountCorrection)) && <PaymentAmounts movements={orderMovements} amounts={corrected}/>}
          {payments.length > 0 && <section className="split-summary">
            <div className="section-top"><h3>{corrected ? 'Pagos originales' : 'Cuenta dividida'}</h3><span className="pill">{displayNumber(payments.length)} {payments.length === 1 ? 'pago' : 'pagos'}</span></div>
            <ul className="split-list">
              {payments.map(payment => {
                const paymentFileName = payment.receipt ? receiptName(payment.receipt, `comprobante-pedido-${order.number}-${payment.label}`) : ''
                const payer = app.data.profiles.find(person => person.id === payment.created_by)
                return <li key={payment.id}>
                  <div><strong>{payment.label}</strong><small>{payment.items.map(item => `${displayNumber(item.quantity)} × ${item.name}`).join(' · ')}</small>{payer && <small className="movement-actor"><span className="actor-avatar">{payer.avatar_path ? <img src={app.profilePhotoUrl(payer.avatar_path)} alt=""/> : payer.name.slice(0,1)}</span>Cobrado por {payer.name}</small>}</div>
                  <span>
                    <b>{money(payment.amount)}</b>
                    <PaymentMethodTag method={payment.method}/>
                    {payment.receipt && <div className="receipt-mini-group">
                      <button type="button" className="receipt-mini" onClick={() => showReceipt(payment.receipt!, `Pedido #${number(order.number)} · ${payment.label}`, paymentFileName)}><ReceiptPreviewThumb app={app} path={payment.receipt} alt=""/>Ver foto</button>
                      <button type="button" className="receipt-mini is-download" onClick={() => void app.downloadReceipt(payment.receipt!, paymentFileName)} aria-label={`Descargar comprobante de ${payment.label}`} title="Descargar foto"><Download size={13}/></button>
                    </div>}
                  </span>
                </li>
              })}
            </ul>
            {!order.paid && <div className="split-progress">
              <span>Cobrado <b>{money(paid)}</b></span>
              <span>Falta <b>{money(remaining)}</b></span>
            </div>}
          </section>}

          {order.paid && <p className="detail-paid">
            <Check size={16}/>
            <span>{!corrected && payments.length ? `Cobrado en ${displayNumber(payments.length)} ${payments.length === 1 ? 'pago' : 'pagos'}` : 'Cobrado con'}</span>
            {methodsForOrder.map(method => <PaymentMethodTag key={method} method={method}/>)}
          </p>}
          {order.receipt && (() => {
            const fileName = receiptName(order.receipt, `comprobante-pedido-${order.number}`)
            return <div className="receipt-attachment-card">
              <button type="button" className="receipt-attachment" onClick={() => showReceipt(order.receipt!, `Comprobante del pedido #${number(order.number)}`, fileName)}>
                <ReceiptPreviewThumb app={app} path={order.receipt} alt={`Comprobante del pedido #${number(order.number)}`}/>
                <span className="receipt-attachment-copy"><strong>Comprobante de pago</strong><small>Toca para abrir en otra página</small></span>
                <ArrowRight size={16}/>
              </button>
              <button type="button" className="receipt-attachment-download" onClick={() => void app.downloadReceipt(order.receipt!, fileName)} aria-label="Descargar foto del comprobante" title="Descargar foto">
                <Download size={16}/><span>Descargar</span>
              </button>
            </div>
          })()}

          <div className="detail-secondary-actions">
            {order.paid && !reopened && owed > 0 && canCash(app.role, 'palatto') && <button type="button" className="btn btn-ghost btn-sm" disabled={app.busy}
              onClick={() => { app.setError(''); setChangingMethod(true) }}><ArrowLeftRight size={17}/>Cambiar medio de pago</button>}
            {(order.paid || !payments.length) && canEdit(app.role, order) && <button className="btn btn-ghost btn-sm" onClick={edit}><Pencil size={17}/>Editar pedido</button>}
            {canDelete && <button className="btn btn-danger-ghost btn-sm" onClick={() => setConfirming(true)}><Trash2 size={17}/>Eliminar pedido</button>}
          </div>
          {canTakeOrders(app.role) && !finalized && <div className="detail-secondary-actions detail-pickup-actions">
            {pickup && <PickupPinShare app={app} orderId={order.id} orderNumber={order.number} exit={close}
              compact whatsapp={Boolean(order.security_code_enabled && order.security_code)}/>}
            {(!pickup || !order.security_code_enabled || !order.security_code) && <button type="button" className="btn btn-ghost btn-sm" onClick={sharePickup}>{pickup ? 'Enviar enlace por WhatsApp' : 'Compartir enlace'}</button>}
            {pickup && ready && (order.pickup_whatsapp_shared_at || order.security_code_enabled) && <button type="button" className="btn btn-ghost btn-sm" disabled={sendingReminder} onClick={() => void resendReadyReminder()}><Bell size={16} aria-hidden="true"/>{sendingReminder ? 'Enviando aviso…' : 'Volver a avisar que está listo'}</button>}
          </div>}
          <span className={sendingReminder || reminderMessage ? 'order-reminder-status' : 'sr-only'} role="status">{sendingReminder ? 'Enviando aviso…' : reminderMessage}</span>
          {extending && <Modal title="Aumentar tiempo" lockScroll={false} close={() => { if (!app.busy) setExtending(false) }}>
            <form className="form-stack" onSubmit={async event => {
              event.preventDefault()
              if (customTime && validMinutes) await addTime(minutes)
            }}>
              <p>Se sumarán los mismos minutos a este pedido y a los siguientes que aún estén en cocina.</p>
              {!customTime ? <>
                <div className="prep-extra-options" role="group" aria-label="Minutos adicionales">
                  {[5, 10, 15].map(value => <button key={value} type="button" className="btn btn-ghost" disabled={app.busy}
                    onClick={() => void addTime(value)}>+{value} min</button>)}
                </div>
                <button type="button" className="btn btn-ghost btn-block" disabled={app.busy} onClick={() => setCustomTime(true)}>Personalizar</button>
              </> : <>
                <label>Minutos adicionales<input type="number" inputMode="numeric" min="1" max="120" step="1" required value={extraMinutes}
                  disabled={app.busy} onChange={event => setExtraMinutes(event.target.value)}/></label>
                <button className="btn btn-primary btn-block" disabled={app.busy || !validMinutes}>Aplicar tiempo</button>
                <button type="button" className="btn btn-ghost btn-block" disabled={app.busy} onClick={() => setCustomTime(false)}>Volver a las opciones</button>
              </>}
              {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
            </form>
          </Modal>}

          <details className="history">
            <summary><History size={15}/>Historial</summary>
            {app.data.audits.filter(audit => audit.order_id === order.id).map(audit => { const actor = app.data.profiles.find(person => person.id === audit.actor); return <p key={audit.id}>{audit.reason}<small>{actor ? `Por ${actor.name} · ` : ''}{dateTime(audit.created_at)}</small></p> })}
            <p>Pedido registrado<small>{creator ? `Por ${creator.name} · ` : ''}{dateTime(order.created_at)}</small></p>
          </details>
        </>}
    </div>
  </Modal>
}

function ChangePaymentMethod({ app, order, methods, close }: { app: Restaurant; order: Order; methods: Method[]; close: () => void }) {
  const [method, setMethod] = useState<Method>(methods.includes('efectivo') && !methods.includes('transferencia') ? 'transferencia' : 'efectivo')
  const [receipt, setReceipt] = useState<string | null>(null)
  const changed = methods.length !== 1 || methods[0] !== method
  const ready = changed && (method === 'efectivo' || Boolean(receipt))

  return <form className="form-stack" onSubmit={async event => {
    event.preventDefault()
    if (ready && !app.busy && await app.correctPaymentMethod(order, method, method === 'transferencia' ? receipt : null)) close()
  }}>
    <div className="detail-total"><span>Total cobrado</span><strong>{money(orderTotal(order))}</strong></div>
    <p>Elige cómo se recibió el total de este pedido. Caja actualizará el registro del cobro.</p>
    <CashMethodOptions method={method} onChange={setMethod} label="Medio de pago correcto" transferLabel="Transferencia" disabled={app.busy}/>
    {changed && method === 'transferencia' && <ReceiptUpload app={app} value={receipt} onChange={setReceipt}/>}
    {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
    <button className="btn btn-primary btn-block btn-lg" disabled={!ready || app.busy}>
      {app.busy ? 'Guardando…' : 'Confirmar cambio'}<Check size={18}/>
    </button>
  </form>
}

function Payment({ app, order, initialSplit, close, view }: { app: Restaurant; order: Order; initialSplit: boolean; close: () => void; view: () => void }) {
  const payments = app.data.order_payments.filter(payment => payment.order_id === order.id).sort((a, b) => a.created_at.localeCompare(b.created_at))
  const [mode, setMode] = useState<'completo' | 'dividir'>(initialSplit || payments.length > 0 ? 'dividir' : 'completo')

  return <Modal title={`Cobrar #${number(order.number)}`} close={close} page>
    {payments.length === 0 && <div className="pay-modes segmented segmented-lg" role="group" aria-label="Forma de cobro">
      <button type="button" className={mode === 'completo' ? 'active' : ''} aria-pressed={mode === 'completo'} onClick={() => setMode('completo')}><Banknote size={18}/>Cobro completo</button>
      <button type="button" className={mode === 'dividir' ? 'active' : ''} aria-pressed={mode === 'dividir'} onClick={() => setMode('dividir')}><Users size={18}/>Dividir cuenta</button>
    </div>}
    {mode === 'dividir'
      ? <SplitPayment app={app} order={order} payments={payments} close={close} view={view}/>
      : <FullPayment app={app} order={order} close={close} view={view}/>}
  </Modal>
}

function FullPayment({ app, order, close, view }: { app: Restaurant; order: Order; close: () => void; view: () => void }) {
  const pickup = orderHasPickup(order)
  const base = total(order.items)
  const current = orderTotal(order)
  const [method, setMethod] = useState<Method | 'combinado'>('efectivo')
  const [received, setReceived] = useState('')
  const [receipt, setReceipt] = useState<string | null>(null)
  const [totalInput, setTotalInput] = useState(() => (current / 100).toFixed(2))
  const [editingTotal, setEditingTotal] = useState(false)
  const [formError, setFormError] = useState('')
  const [cashPart, setCashPart] = useState('')
  const [paymentConfirmation, setPaymentConfirmation] = useState(false)
  const parsed = totalInput.trim() === '' ? current : cents(totalInput)
  const amount = Number.isFinite(parsed) ? parsed : 0
  const changed = amount !== base
  const drinksSubtotal = total(order.items, 'carreta')
  const belowDrinksSubtotal = total(order.items, 'palatto') > 0 && amount < drinksSubtotal
  const given = cents(received)
  const cashDue = method === 'efectivo' ? amount : method === 'combinado' ? cents(cashPart) : 0
  const change = Math.max(0, given - cashDue)
  const quick = [...new Set([cashDue || amount, 500, 1000, 2000, 5000])].filter(value => value >= (cashDue || amount) && value > 0).slice(0, 4)

  return <>
  <form className="form-stack" onSubmit={async event => {
    event.preventDefault()
    if (app.busy || order.paid) return
    setFormError('')
    if (!Number.isFinite(amount) || amount <= 0) { setFormError('El total debe ser un importe mayor a cero.'); return }
    if (belowDrinksSubtotal) return
    const cash = method === 'efectivo' ? amount : method === 'transferencia' ? 0 : cents(cashPart)
    const transfer = amount - cash
    if (cash < 0 || transfer < 0 || (method === 'combinado' && (!Number.isInteger(cash) || cash <= 0 || transfer <= 0))) { setFormError('Indica un importe válido en efectivo y otro en transferencia.'); return }
    if (pickup) setPaymentConfirmation(true)
    else if (await app.collectOrder(order, cash, transfer, given, receipt, amount, false)) close()
  }}>
    <div className="pay-total">
      <span>Total a cobrar</span>
      {editingTotal
        ? <div className="pay-total-edit">
            <input type="number" inputMode="decimal" autoFocus min="0.01" max="1000000" step="0.01" value={totalInput} onChange={event => { setTotalInput(event.target.value); setFormError('') }} onKeyDown={event => { if (event.key !== 'Enter') return; event.preventDefault(); if (Number.isFinite(amount) && amount > 0) setEditingTotal(false) }} aria-label="Total final"/>
            <button type="button" className="icon-button" aria-label="Guardar total" onClick={() => { if (!Number.isFinite(amount) || amount <= 0) setFormError('El total debe ser un importe mayor a cero.'); else setEditingTotal(false) }}><Check size={18}/></button>
          </div>
        : <div className="pay-total-row">
            <strong>{money(amount)}</strong>
            <button type="button" className="icon-button" aria-label="Editar el total" onClick={() => { setTotalInput((amount / 100).toFixed(2)); setEditingTotal(true); setFormError('') }}><Pencil size={17}/></button>
          </div>}
      <small>{orderService(order)} · {displayNumber(order.items.reduce((count, item) => count + item.quantity, 0))} artículos</small>
      {changed && <small className="pay-adjust-note">Original {money(base)} · Ajuste {amount > base ? '+' : ''}{money(amount - base)}</small>}
    </div>

    {changed && <button type="button" className="link-button" onClick={() => { setTotalInput((base / 100).toFixed(2)); setEditingTotal(false); setFormError('') }}>Usar total original ({money(base)})</button>}

    <div className="segmented segmented-lg payment-options" role="group" aria-label="Forma de pago">
      {(['efectivo', 'transferencia', 'combinado'] as const).map(option => <button type="button" key={option} className={method === option ? 'active' : ''} aria-pressed={method === option} onClick={() => setMethod(option)}>
        <span className="payment-option-marks">{option === 'combinado' ? <><PaymentMethodIcon method="efectivo"/><PaymentMethodIcon method="transferencia"/></> : <PaymentMethodIcon method={option}/>}</span>
        <span>{option === 'efectivo' ? 'Efectivo' : option === 'transferencia' ? 'Transferencias' : 'Combinado'}</span>
      </button>)}
    </div>

    {method === 'combinado' && <>
      <label>Parte en efectivo ($)<input type="number" inputMode="decimal" min="0.01" max={(amount - 1) / 100} step="0.01" value={cashPart} onChange={event => setCashPart(event.target.value)} placeholder="2.00" required/></label>
      <div className="change-box"><span>Parte en transferencia</span><strong>{money(Math.max(0, amount - (Number.isFinite(cents(cashPart)) ? cents(cashPart) : 0)))}</strong></div>
    </>}

    {method === 'efectivo' || (method === 'combinado' && cents(cashPart) > 0)
      ? <>
          <div className="quick-cash" role="group" aria-label="Efectivo recibido">
            {quick.map(value => <button type="button" key={value} className={`quick-cash-btn ${given === value ? 'active' : ''}`} onClick={() => setReceived(String(value / 100))}>
              {value === amount ? 'Exacto' : money(value)}
            </button>)}
          </div>
          <label>Efectivo recibido ($)
            <input type="number" inputMode="decimal" min={cashDue / 100} step="0.01" value={received} onChange={event => setReceived(event.target.value)} placeholder="0.00" required/>
          </label>
          <div className={`change-box ${change > 0 ? 'has-change' : ''}`}>
            <span>Suelto</span><strong>{money(change)}</strong>
          </div>
        </>
      : null}
    {(method === 'transferencia' || (method === 'combinado' && cents(cashPart) < amount)) && <ReceiptUpload app={app} value={receipt} onChange={setReceipt}/>}

    <button type="button" className="link-button" onClick={view}>Ver detalle o editar<ArrowRight size={16}/></button>

    {belowDrinksSubtotal && <p className="alert alert-error" role="alert">El total debe cubrir el subtotal de bebidas de {money(drinksSubtotal)}.</p>}
    {(formError || app.error) && <p className="alert alert-error" role="alert">{formError || app.error}</p>}
    <button className="btn btn-money btn-lg btn-block" disabled={app.busy || order.paid || belowDrinksSubtotal || amount <= 0 || (method === 'efectivo' ? given < amount : method === 'transferencia' ? !receipt : cents(cashPart) <= 0 || cents(cashPart) >= amount || given < cents(cashPart) || !receipt)}>
      {order.paid ? 'Pedido cobrado' : app.busy ? 'Guardando…' : pickup ? 'Confirmar pago' : 'Cobrar'}<Check size={19}/>
    </button>
  </form>
  {pickup && paymentConfirmation && <Modal title="¿Cómo quieres cerrar este cobro?" close={() => { if (!app.busy) setPaymentConfirmation(false) }} lockScroll={false}>
    <div className="payment-confirm-question">
      <p className="payment-confirm-total">Total a cobrar <strong>{money(amount)}</strong></p>
      <button type="button" className="payment-choice-option" disabled={app.busy} onClick={async () => { if (await app.collectOrder(order, cashDue, amount - cashDue, given, receipt, amount, false)) close() }}><span><Banknote size={20}/><strong>Solo cobrar</strong><small>Registra el pago y deja pendiente la entrega.</small></span><ArrowRight size={18}/></button>
      <button type="button" className="payment-choice-option" disabled={app.busy || Boolean(order.prep_paused_at)} onClick={async () => { if (await app.collectOrder(order, cashDue, amount - cashDue, given, receipt, amount, true)) close() }}><span><CheckCheck size={20}/><strong>Cobrar y entregar</strong><small>{order.prep_paused_at ? 'Resuelve primero la solicitud de cambios.' : 'Registra el pago y la entrega.'}</small></span><ArrowRight size={18}/></button>
      {(formError || app.error) && <p className="alert alert-error" role="alert">{formError || app.error}</p>}
    </div>
  </Modal>}
  </>
}

function SplitPayment({ app, order, payments, close, view }: { app: Restaurant; order: Order; payments: OrderPayment[]; close: () => void; view: () => void }) {
  const [label, setLabel] = useState(`Persona ${payments.length + 1}`)
  const [method, setMethod] = useState<Method>('efectivo')
  const [received, setReceived] = useState('')
  const [receipt, setReceipt] = useState<string | null>(null)
  const [picked, setPicked] = useState<Record<string, number>>({})

  const assigned = new Map<string, { quantity: number; takeaway: number }>()
  for (const payment of payments) {
    for (const item of payment.items) {
      const previous = assigned.get(item.product_id) ?? { quantity: 0, takeaway: 0 }
      assigned.set(item.product_id, { quantity: previous.quantity + item.quantity, takeaway: previous.takeaway + (item.takeaway_quantity || 0) })
    }
  }
  const lines = order.items.flatMap(item => {
    const previous = assigned.get(item.product_id)
    const remaining = Math.max(0, item.quantity - (previous?.quantity ?? 0))
    const take = Math.max(0, Math.min(remaining, (item.takeaway_quantity || 0) - (previous?.takeaway ?? 0)))
    return [
      { item, key: item.product_id + ':serve', takeaway: false, available: remaining - take, unit: item.price },
      { item, key: item.product_id + ':take', takeaway: true, available: take, unit: item.price + (item.takeaway_fee || 0) },
    ].filter(line => line.available > 0)
  })
  const pickedItems = new Map<string, Item>()
  for (const line of lines) {
    const quantity = Math.min(line.available, picked[line.key] || 0)
    if (!quantity) continue
    const previous = pickedItems.get(line.item.product_id)
    pickedItems.set(line.item.product_id, {
      ...line.item,
      quantity: (previous?.quantity ?? 0) + quantity,
      takeaway_quantity: (previous?.takeaway_quantity ?? 0) + (line.takeaway ? quantity : 0),
    })
  }
  const selected = [...pickedItems.values()]
  const amount = selected.reduce((sum, item) => sum + itemTotal(item), 0)
  const given = cents(received)
  const change = Math.max(0, given - amount)
  const paid = payments.reduce((sum, payment) => sum + payment.amount, 0)
  const owed = orderTotal(order)
  const remaining = Math.max(0, owed - paid)
  const ready = label.trim().length > 0 && selected.length > 0 && (method === 'transferencia' ? !!receipt : given >= amount)

  function move(productId: string, delta: number, max: number) {
    setPicked(current => ({ ...current, [productId]: Math.max(0, Math.min(max, (current[productId] || 0) + delta)) }))
  }

  return <form className="form-stack" onSubmit={async event => {
    event.preventDefault()
    if (!ready || app.busy) return
    if (await app.splitPay(order, label, selected, method, given, receipt)) close()
  }}>
    <div className="pay-total">
      <span>Falta por cobrar</span>
      <strong>{money(remaining)}</strong>
      <small>{payments.length ? `${displayNumber(payments.length)} ${payments.length === 1 ? 'persona ya pagó' : 'personas ya pagaron'} · ${money(paid)} cobrado` : 'Elige qué productos paga cada persona'}</small>
    </div>

    {payments.length > 0 && <ul className="split-list compact">
      {payments.map((payment, index) => <li key={index}>
        <div><strong>{payment.label}</strong><small>{payment.items.map(item => `${displayNumber(item.quantity)} × ${item.name}${item.takeaway_quantity ? ` (${displayNumber(item.takeaway_quantity)} para llevar)` : ''}`).join(' · ')}</small></div>
        <span><b>{money(payment.amount)}</b></span>
      </li>)}
    </ul>}

    <label>¿Quién paga?<input value={label} onChange={event => setLabel(event.target.value)} maxLength={60} required placeholder="Nombre de la persona"/></label>

    <div className="split-picker">
      <div className="section-top"><p className="field-label">Productos de esta persona</p><span className="muted small">{displayNumber(selected.reduce((sum, item) => sum + item.quantity, 0))} elegidos</span></div>
      <ul>
        {lines.map(({ item, key, takeaway, available, unit }) => {
          const count = Math.min(available, picked[key] || 0)
          const service = takeaway ? 'para llevar' : 'para servir'
          return <li key={key} className={count ? 'picked' : ''}>
            <div className="basket-info">
              <strong>{item.name}</strong>
              <small>{takeaway ? 'Para llevar' : 'Para servir'} · {money(unit)}{takeaway && !!item.takeaway_fee && ` (incluye ${money(item.takeaway_fee)})`} · quedan {displayNumber(available)}</small>
            </div>
            <div className="stepper">
              <button type="button" aria-label={`Quitar uno de ${item.name} ${service}`} onClick={() => move(key, -1, available)} disabled={!count}><Minus size={16}/></button>
              <span>{count}</span>
              <button type="button" aria-label={`Añadir uno de ${item.name} ${service}`} onClick={() => move(key, 1, available)} disabled={count >= available}><Plus size={16}/></button>
            </div>
            <b className="basket-price">{money(unit * count)}</b>
          </li>
        })}
        {!lines.length && <li className="empty-line">Este pedido ya está repartido por completo.</li>}
      </ul>
    </div>

    <div className="split-total"><span>Esta persona paga</span><strong>{money(amount)}</strong></div>

    <div className="segmented segmented-lg payment-options" role="group" aria-label="Forma de pago de esta persona">
      {(['efectivo', 'transferencia'] as Method[]).map(option => <button type="button" key={option} className={method === option ? 'active' : ''} aria-pressed={method === option} onClick={() => setMethod(option)}>
        <PaymentMethodIcon method={option}/><span>{option === 'efectivo' ? 'Efectivo' : 'Transferencias'}</span>
      </button>)}
    </div>

    {method === 'transferencia'
      ? <ReceiptUpload app={app} value={receipt} onChange={setReceipt}/>
      : amount > 0
        ? <>
            <div className="quick-cash" role="group" aria-label="Efectivo recibido">
              {[...new Set([amount, 500, 1000, 2000, 5000])].filter(value => value >= amount).slice(0, 4).map(value => <button type="button" key={value} className={`quick-cash-btn ${given === value ? 'active' : ''}`} onClick={() => setReceived(String(value / 100))}>
                {value === amount ? 'Exacto' : money(value)}
              </button>)}
            </div>
            <label>Efectivo recibido ($)
              <input type="number" inputMode="decimal" min={amount / 100} step="0.01" value={received} onChange={event => setReceived(event.target.value)} placeholder="0.00" required/>
            </label>
            <div className={`change-box ${change > 0 ? 'has-change' : ''}`}><span>Suelto</span><strong>{money(change)}</strong></div>
          </>
        : <p className="empty-line">Elige los productos de esta persona para calcular el importe.</p>}

    <button type="button" className="link-button" onClick={view}>Ver detalle<ArrowRight size={16}/></button>

    {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
    <button className="btn btn-money btn-lg btn-block" disabled={app.busy || !ready}>
      {app.busy ? 'Guardando…' : amount >= remaining ? 'Cobrar y cerrar cuenta' : 'Registrar pago'}<Check size={19}/>
    </button>
  </form>
}

/* ------------------------------------------------------------ Nuevo pedido */

function isEntireOrderTakeaway(items: Item[]) {
  return items.length > 0 && items.every(item => (item.takeaway_quantity ?? 0) >= item.quantity)
}

function formatQueueTime(minutes: number) {
  const rest = String(minutes % 60).padStart(2, '0')
  return minutes < 60 ? `${rest} min` : `${Math.floor(minutes / 60)} h ${rest} min`
}

function OrderEditor({ app, order, back, done, pay }: { app: Restaurant; order?: Order; back: () => void; done: () => void; pay: (order: string | Order) => void }) {
  const [picker, setPicker] = useState(false)
  const [expandedService, setExpandedService] = useState<string | null>(null)
  const [showNotes, setShowNotes] = useState(Boolean(order?.notes))
  const [items, setItems] = useState<Item[]>(order?.items || [])
  const [notes, setNotes] = useState(order?.notes || '')
  const [correctionReason, setCorrectionReason] = useState('')
  const [correctedAmount, setCorrectedAmount] = useState(() => order?.paid ? (orderTotal(order) / 100).toFixed(2) : '')
  const [correctionMethod, setCorrectionMethod] = useState<Method | null>(null)
  const [correctionReceipt, setCorrectionReceipt] = useState<string | null>(null)
  const [confirmedDelta, setConfirmedDelta] = useState<number | null>(null)
  const [queuePrompt, setQueuePrompt] = useState(false)
  const [pickupFollowup, setPickupFollowup] = useState<{ orderId: string; orderNumber?: number; next: () => void; code?: string; edited?: boolean } | null>(null)
  const [customizeQueueTime, setCustomizeQueueTime] = useState(false)
  const [queueMinutes, setQueueMinutes] = useState(10)
  const [queueCharge, setQueueCharge] = useState(false)

  const allTakeaway = isEntireOrderTakeaway(items)
  const itemsTotal = total(items)
  const takeawayFee = items.reduce((sum, item) => sum + (item.takeaway_fee || 0) * (item.takeaway_quantity || 0), 0)
  const subtotal = itemsTotal - takeawayFee
  const originalPaid = order?.paid ? orderTotal(order) : 0
  const serviceFeeChange = order?.paid ? takeawayConversionFee(order.items, items) : 0
  const isServiceCorrection = serviceFeeChange !== 0
  const keepPaidAmount = Boolean(order?.paid && (isReopenedOrderInProcess(order) || preparationTimerRunning(order)))
  const newPaid = isServiceCorrection ? Math.max(0, originalPaid + serviceFeeChange)
    : keepPaidAmount ? originalPaid : correctedAmount.trim() ? cents(correctedAmount) : NaN
  const delta = Number.isSafeInteger(newPaid) ? newPaid - originalPaid : 0
  const needsReceipt = delta > 0 && correctionMethod === 'transferencia'
  const validCorrection = !order?.paid || (Number.isSafeInteger(newPaid) && newPaid >= 0 && newPaid <= 100_000_000
    && (delta === 0 || ((isServiceCorrection || correctionReason.trim().length >= 3) && correctionMethod
      && confirmedDelta === delta && (!needsReceipt || correctionReceipt))))
  const finalTotal = order?.paid && Number.isSafeInteger(newPaid) ? newPaid : itemsTotal
  const priceAdjustment = finalTotal - itemsTotal
  const quantityTotal = items.reduce((sum, item) => sum + item.quantity, 0)
  const orderDay = dayKey(new Date())
  const nextNumber = order?.number ?? app.data.orders.reduce((last, item) =>
    (item.order_day ?? dayKey(item.created_at)) === orderDay ? Math.max(last, item.number) : last, 0) + 1
  const pickupNumber = pickupFollowup?.orderNumber
    ?? (pickupFollowup ? app.data.orders.find(item => item.id === pickupFollowup.orderId)?.number : undefined)
  const kitchenItemsToPrepare = order ? additionalKitchenItems(order.items, items) : items
  const hasKitchenItems = kitchenItemsToPrepare.some(item => !itemIsDrink(item))
  const shouldQueue = hasKitchenItems && (!order || preparationWindowEnded(order))
  const shouldExtend = Boolean(order && hasKitchenItems && preparationTimerRunning(order))
  const learnedTimes = useMemo(() => learnPreparationTimes(app.data.orders, app.data.audits), [app.data.orders, app.data.audits])
  const prepProducts = useMemo(() => new Map(app.data.products.map(product => [product.id, product])), [app.data.products])
  const queueRecommendation = estimatePreparation({ id: order?.id || 'new', items: kitchenItemsToPrepare }, app.data.orders, learnedTimes, prepProducts, !order)
  const displayedQueueMinutes = order ? queueMinutes + queueRecommendation.queueMinutes : queueMinutes
  const queueAction = order ? 'Volver a poner en cola' : 'Poner en cola'

  function add(product: Product) {
    setPicker(false)
    setItems(current => {
      const packAll = isEntireOrderTakeaway(current)
      const found = current.find(item => item.product_id === product.id)
      return found
        ? current.map(item => {
            if (item.product_id !== product.id) return item
            const quantity = Math.min(99, item.quantity + 1)
            return { ...item, quantity, takeaway_quantity: packAll ? quantity : Math.min(quantity, item.takeaway_quantity || 0) }
          })
        : [...current, {
            product_id: product.id,
            name: product.name,
            price: product.price,
            base_price: product.price,
            takeaway_fee: product.takeaway_fee || 0,
            takeaway_quantity: packAll ? 1 : 0,
            is_drink: Boolean(product.is_drink),
            business: product.business,
            quantity: 1,
          }]
    })
  }
  function quantity(id: string, delta: number) {
    setItems(current => {
      const packAll = isEntireOrderTakeaway(current)
      return current.map(item => {
        if (item.product_id !== id) return item
        const next = Math.min(99, item.quantity + delta)
        return { ...item, quantity: next, takeaway_quantity: packAll ? next : Math.min(next, item.takeaway_quantity || 0) }
      }).filter(item => item.quantity > 0)
    })
  }
  function takeaway(id: string, delta: number) {
    setItems(current => current.map(item => item.product_id === id
      ? { ...item, takeaway_quantity: Math.max(0, Math.min(item.quantity, (item.takeaway_quantity || 0) + delta)) }
      : item))
  }
  function setAllTakeaway(value: boolean) {
    setItems(current => current.map(item => ({ ...item, takeaway_quantity: value ? item.quantity : 0 })))
  }
  async function save(charge: boolean, prepMinutes?: number) {
    if (!items.length) { app.setError('Añade al menos un producto.'); return }
    if (!validCorrection || app.busy) return
    const correction = order?.paid ? {
      amount: newPaid,
      reason: isServiceCorrection ? 'Cambio entre servir y llevar' : delta === 0 ? 'Edición sin cambio en el cobro' : correctionReason.trim(),
      method: delta === 0 ? null : correctionMethod,
      receipt: needsReceipt ? correctionReceipt : null,
    } : undefined
    const saved = await app.saveOrder(order?.customer?.trim() || 'Pedido', notes, items, order, allTakeaway, prepMinutes, false, correction)
    if (!saved) return
    setQueuePrompt(false)
    if (order?.paid) { done(); return }
    const continueFlow = () => {
      if (charge) pay(saved)
      else done()
    }
    if (allTakeaway || items.some(item => (item.takeaway_quantity || 0) > 0)) {
      const updated = typeof saved === 'string' ? order : saved
      setPickupFollowup({
        orderId: updated?.id ?? String(saved),
        orderNumber: updated?.number,
        next: continueFlow,
        code: updated?.security_code_enabled ? updated.security_code ?? undefined : undefined,
        edited: Boolean(order),
      })
      return
    }
    continueFlow()
  }
  async function submit(charge: boolean) {
    if (!items.length) { app.setError('Añade al menos un producto.'); return }
    await continueSubmit(charge)
  }
  async function continueSubmit(charge: boolean) {
    if (hasKitchenItems && (!order || preparationWindowEnded(order))) {
      setQueueMinutes(order ? queueRecommendation.prepMinutes : queueRecommendation.minutes)
      setQueueCharge(charge)
      setCustomizeQueueTime(false)
      setQueuePrompt(true)
      return
    }
    const extraMinutes = order && hasKitchenItems && preparationTimerRunning(order) ? queueRecommendation.prepMinutes : undefined
    await save(charge, extraMinutes)
  }

  return <div className="editor">
    <header className="editor-bar">
      <button className="icon-button" onClick={back} aria-label="Volver"><ChevronLeft size={22}/></button>
      <div><p className="eyebrow">{order?.paid ? 'Corregir' : order ? 'Editar' : 'Nuevo'}</p><h1>{order || app.dataReady ? `Pedido #${number(nextNumber)}` : 'Pedido'}</h1></div>
      <button className="btn btn-ghost btn-sm" onClick={back}>Cancelar</button>
    </header>

    <form className="editor-form" onSubmit={event => { event.preventDefault(); void submit(false) }}>
      <section className="editor-section">
        <div className="section-top"><p className="field-label">Productos</p>{items.length > 0 && <span className="muted small">{displayNumber(quantityTotal)} {quantityTotal === 1 ? 'artículo' : 'artículos'}</span>}</div>
        {items.length === 0
          ? <div className="add-first-hint">Aún no has agregado productos.</div>
          : <>
              <div className="takeaway-summary">
                <span>Todo para llevar</span>
                <button type="button" className={`app-switch ${allTakeaway ? 'is-on' : ''}`} role="switch" aria-checked={allTakeaway} aria-label="Para llevar todo el pedido" onClick={() => setAllTakeaway(!allTakeaway)}><span/></button>
              </div>
              <ul className="basket order-editor-basket">
                {items.map(item => {
                  const packed = item.takeaway_quantity ?? 0
                  const serving = item.quantity - packed
                  const serviceOpen = expandedService === item.product_id
                  const serviceId = `order-service-${item.product_id}`
                  const service = packed === 0 ? 'Para servir' : serving === 0 ? 'Para llevar' : `${displayNumber(serving)} servir · ${displayNumber(packed)} llevar`
                  return <li key={item.product_id}>
                    <div className="basket-info"><strong>{item.name}</strong></div>
                    <b className="basket-price">{money(item.price * item.quantity)}</b>
                    <div className="stepper">
                      <button type="button" aria-label={`Quitar uno de ${item.name}`} onClick={() => quantity(item.product_id, -1)}><Minus size={16}/></button>
                      <span>{displayNumber(item.quantity)}</span>
                      <button type="button" aria-label={`Añadir uno de ${item.name}`} onClick={() => quantity(item.product_id, 1)}
                        disabled={item.quantity >= 99 || !app.data.products.find(product => product.id === item.product_id)?.active}><Plus size={16}/></button>
                    </div>
                    <button type="button" className="takeaway-control" aria-label={`Cambiar servicio de ${item.name}: ${service}`}
                      aria-controls={serviceId} aria-expanded={serviceOpen} onClick={() => setExpandedService(serviceOpen ? null : item.product_id)}>
                      {packed > 0 ? <ShoppingBag size={15} aria-hidden="true"/> : <Receipt size={15} aria-hidden="true"/>}
                      <span>{service}</span><ChevronRight size={14} aria-hidden="true"/>
                    </button>
                    <div id={serviceId} className="takeaway-item-edit" hidden={!serviceOpen} role="group" aria-label={`Repartir ${item.name}`}>
                      <button type="button" disabled={packed === 0} onClick={() => takeaway(item.product_id, -1)}
                        aria-label={`Pasar uno de ${item.name} a servir`}>
                        <span>Servir</span><strong>{displayNumber(serving)}</strong><Plus size={15} aria-hidden="true"/>
                      </button>
                      <button type="button" disabled={serving === 0} onClick={() => takeaway(item.product_id, 1)}
                        aria-label={`Pasar uno de ${item.name} a llevar`}>
                        <span>Llevar</span><strong>{displayNumber(packed)}</strong><Plus size={15} aria-hidden="true"/>
                      </button>
                    </div>
                  </li>
                })}
              </ul>
            </>}
        <button type="button" className="btn btn-ghost btn-block" onClick={() => setPicker(true)}><Plus size={18}/>Agregar producto</button>
        {order && shouldQueue && <p className="muted small">
          Tiempo estimado para lo agregado · {queueRecommendation.minutes} min
        </p>}
        {shouldExtend && <p className="muted small">
          Se sumarán {queueRecommendation.prepMinutes} min al contador al guardar.
        </p>}
      </section>

      <section className="editor-section">
        <button type="button" className="section-toggle" aria-expanded={showNotes} onClick={() => setShowNotes(!showNotes)}>
          <Pencil size={16}/>{showNotes ? 'Ocultar instrucciones' : notes ? 'Editar instrucciones' : 'Añadir instrucciones'}
        </button>
        {showNotes && <textarea id="order-notes" value={notes} onChange={event => setNotes(event.target.value)} maxLength={2000} rows={2} placeholder="Sin cebolla, salsa aparte…" aria-label="Instrucciones para cocina"/>}
      </section>

      {order?.paid ? <section className="editor-section form-stack">
        <h2>Corrección del pedido cobrado</h2>
        <div className="split-total"><span>Cobrado hasta ahora</span><strong>{money(originalPaid)}</strong></div>
        {!keepPaidAmount && !isServiceCorrection && <>
          <label>Total final del pedido ($)<input type="number" inputMode="decimal" min="0" max="1000000" step="0.01" required value={correctedAmount} onChange={event => { setCorrectedAmount(event.target.value); setConfirmedDelta(null) }}/></label>
          <button type="button" className="link-button" onClick={() => { setCorrectedAmount((itemsTotal / 100).toFixed(2)); setConfirmedDelta(null) }}>Usar total calculado · {money(itemsTotal)}</button>
        </>}
        {delta !== 0 && <>
          <div className="split-total"><span>{delta > 0 ? 'Cobro adicional' : 'Devolución'}</span><strong>{money(Math.abs(delta))}</strong></div>
          <label>Medio de {delta > 0 ? 'cobro' : 'devolución'}<select required value={correctionMethod ?? ''} onChange={event => { setCorrectionMethod((event.target.value || null) as Method | null); setConfirmedDelta(null) }}>
            <option value="">Seleccionar medio</option><option value="efectivo">Efectivo</option><option value="transferencia">Transferencias</option>
          </select></label>
          {needsReceipt && <ReceiptUpload app={app} value={correctionReceipt} onChange={setCorrectionReceipt}/>}
          <label><input type="checkbox" checked={confirmedDelta === delta} onChange={event => setConfirmedDelta(event.target.checked ? delta : null)}/> {delta > 0 ? 'Ya cobré' : 'Ya devolví'} la diferencia</label>
          {!isServiceCorrection && <label>Motivo de la corrección<textarea value={correctionReason} onChange={event => setCorrectionReason(event.target.value)} minLength={3} maxLength={300} rows={2} required/></label>}
        </>}
      </section> : order && <section className="editor-section">
        <p className="muted small">Los cambios quedan registrados en el historial.</p>
      </section>}

      {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}

      <div className="editor-foot">
        <dl className="editor-costs">
          <div><dt>Subtotal</dt><dd>{money(subtotal)}</dd></div>
          {takeawayFee > 0 && <div><dt>Recargo para llevar</dt><dd>+{money(takeawayFee)}</dd></div>}
          {priceAdjustment !== 0 && <div><dt>Ajuste del pedido</dt><dd>{priceAdjustment > 0 ? '+' : ''}{money(priceAdjustment)}</dd></div>}
          <div className="editor-costs-total"><dt>{order?.paid ? 'Total final' : 'Total'}</dt><dd>{money(finalTotal)}</dd></div>
        </dl>
        <div className="editor-foot-actions">
          {!order?.paid && <button type="button" className="btn btn-money btn-lg" disabled={app.busy || !items.length} onClick={() => void submit(true)}>
            {app.busy ? 'Guardando…' : 'Cobrar ahora'}<Banknote size={18}/>
          </button>}
          <button type="submit" className="btn btn-primary btn-lg" disabled={app.busy || !items.length || !validCorrection}>
            {app.busy ? 'Guardando…' : order ? 'Guardar cambio' : shouldQueue ? 'Poner en cola' : 'Enviar pedido'}<ArrowRight size={19}/>
          </button>
        </div>
      </div>
    </form>

    {picker && <Modal title="Agregar productos" close={() => setPicker(false)} large>
      <ProductPicker app={app} selected={items} add={add}/>
    </Modal>}

    {pickupFollowup && <Modal title={pickupFollowup.code ? 'Compartir PIN y enlace' : pickupFollowup.edited ? 'Pedido actualizado' : 'Pedido en cola'} close={() => { const current = pickupFollowup; setPickupFollowup(null); current.next() }}>
      <div className="queue-time-prompt">
        {!pickupFollowup.code ? <>
          <p>El pedido{pickupNumber !== undefined && <> <strong>#{number(pickupNumber)}</strong></>} {pickupFollowup.edited ? 'se actualizó.' : 'ya está en cola.'} ¿Quieres crear un PIN y compartir el enlace de seguimiento?</p>
          {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
          <button type="button" className="btn btn-primary btn-lg btn-block" disabled={app.busy} onClick={async () => { const code = await app.enablePickupCode(pickupFollowup.orderId); if (code) setPickupFollowup(current => current ? { ...current, code } : current) }}>{app.busy ? 'Creando código…' : 'Crear y compartir código'}</button>
          <PickupWhatsAppButton app={app} order={{ id: pickupFollowup.orderId, number: pickupNumber }} className="btn btn-ghost btn-block">Enviar enlace sin PIN por WhatsApp</PickupWhatsAppButton>
          <button type="button" className="btn btn-ghost btn-block" disabled={app.busy} onClick={() => { const current = pickupFollowup; setPickupFollowup(null); current.next() }}>Continuar sin PIN</button>
        </> : <>
          <p>Comparte este código con el cliente para que pueda retirar su pedido.</p>
          <strong className="queue-time-picked pickup-followup-code">{pickupFollowup.code}</strong>
          <PickupPinShare app={app} orderId={pickupFollowup.orderId} orderNumber={pickupNumber} exit={() => { setPickupFollowup(null); done() }}/>
          <button type="button" className="btn btn-ghost btn-block" onClick={() => { const current = pickupFollowup; setPickupFollowup(null); current.next() }}>Continuar</button>
        </>}
      </div>
    </Modal>}

    {queuePrompt && <Modal title={customizeQueueTime ? 'Personalizar tiempo' : 'Tiempo de preparación'} close={() => setQueuePrompt(false)}>
      {!customizeQueueTime ? <div className="queue-time-prompt">
        <div className="queue-time-recommended"><span>Tiempo recomendado</span><strong>{formatQueueTime(displayedQueueMinutes)}</strong></div>
        <p className="muted small">{queueRecommendation.queueMinutes > 0 ? `Preparación: ${order ? queueMinutes : queueRecommendation.prepMinutes} min · Espera en cola: ${queueRecommendation.queueMinutes} min.` : order ? 'Tiempo para preparar las unidades agregadas.' : 'Sin espera en cola. Tiempo estimado para preparar este pedido.'}</p>
        {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
        <button type="button" className="btn btn-ghost btn-block queue-time-customize" onClick={() => setCustomizeQueueTime(true)}>Personalizar tiempo</button>
        <button type="button" className="btn btn-primary btn-lg btn-block" disabled={app.busy || queueMinutes < 1} onClick={() => void save(queueCharge, queueMinutes)}>{app.busy ? 'Enviando…' : queueAction}<ArrowRight size={18}/></button>
      </div> : <div className="queue-time-prompt queue-time-wheel-view">
        <p>{order ? 'Elige cuánto tarda la preparación de lo agregado.' : 'Desliza los números para elegir cuánto tardará.'}</p>
        <div className="time-wheel-group"><TimeWheel label="Horas" value={Math.floor(queueMinutes / 60)} max={4} onChange={value => setQueueMinutes(Math.min(240, value * 60 + Math.min(queueMinutes % 60, value === 4 ? 0 : 59)))}/><span className="time-wheel-unit">h</span><TimeWheel label="Minutos" value={queueMinutes % 60} max={Math.floor(queueMinutes / 60) === 4 ? 0 : 59} onChange={value => setQueueMinutes(Math.min(240, Math.floor(queueMinutes / 60) * 60 + value))}/><span className="time-wheel-unit">min</span></div>
        <strong className="queue-time-picked">{formatQueueTime(queueMinutes)}</strong>
        {order && queueRecommendation.queueMinutes > 0 && <small className="muted">Total con espera en cola · {formatQueueTime(displayedQueueMinutes)}</small>}
        {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
        <button type="button" className="btn btn-primary btn-lg btn-block" disabled={app.busy || queueMinutes < 1} onClick={() => void save(queueCharge, queueMinutes)}>{app.busy ? 'Enviando…' : queueAction}<ArrowRight size={18}/></button>
        <button type="button" className="btn btn-ghost btn-block" onClick={() => setCustomizeQueueTime(false)}>Volver</button>
      </div>}
    </Modal>}
  </div>
}

type PickerFilter = 'todos' | 'recientes' | 'vendidos' | 'comida' | 'bebidas'
const pickerFilters: { id: PickerFilter; label: string }[] = [
  { id: 'todos', label: 'Todos' },
  { id: 'recientes', label: 'Recientes' },
  { id: 'vendidos', label: 'Más vendidos' },
  { id: 'comida', label: 'Comidas' },
  { id: 'bebidas', label: 'Aguas y colas' },
]

function ProductPicker({ app, selected, add }: { app: Restaurant; selected: Item[]; add: (product: Product) => void }) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<PickerFilter>('todos')
  const { latest, sold } = useMemo(() => {
    const latest = new Map<string, number>()
    const sold = new Map<string, number>()
    for (const order of app.data.orders) {
      const time = new Date(order.paid_at || order.created_at).getTime()
      for (const item of order.items) {
        latest.set(item.product_id, Math.max(latest.get(item.product_id) || 0, time))
        if (order.paid) sold.set(item.product_id, (sold.get(item.product_id) || 0) + item.quantity)
      }
    }
    return { latest, sold }
  }, [app.data.orders])

  const todayKey = dayKey(new Date())
  const matches = app.data.products.filter(product =>
    product.active && product.name.toLowerCase().includes(search.trim().toLowerCase()))
  const products = matches.filter(product => filter === 'comida'
    ? !product.is_drink
    : filter === 'bebidas'
      ? Boolean(product.is_drink)
      : true)
  if (filter === 'recientes') products.sort((a, b) => (latest.get(b.id) || 0) - (latest.get(a.id) || 0) || a.name.localeCompare(b.name))
  if (filter === 'vendidos') products.sort((a, b) => (sold.get(b.id) || 0) - (sold.get(a.id) || 0) || a.name.localeCompare(b.name))

  return <section className="picker">
    <label className="search"><Search size={18}/><input value={search} onChange={event => setSearch(event.target.value)} autoFocus placeholder="Buscar producto" aria-label="Buscar producto"/></label>
    <div className="segmented picker-filters" role="group" aria-label="Filtrar productos">
      {pickerFilters.map(item => <button type="button" key={item.id} className={filter === item.id ? 'active' : ''} aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>{item.label}</button>)}
    </div>
    {!products.length
      ? <Empty title={search ? 'No encontramos ese producto' : 'Sin productos'}>{search ? 'Prueba otra búsqueda o cambia el filtro.' : filter !== 'todos' ? 'No hay productos en este filtro.' : 'Agrega productos desde Menú.'}</Empty>
      : <div className="product-list">
          {products.map(product => {
            const count = selected.find(item => item.product_id === product.id)?.quantity
            const soldOut = product.sold_out_on === todayKey
            return <button type="button" key={product.id} className={`product-row${soldOut ? ' is-sold-out' : ''}`} disabled={soldOut} onClick={() => add(product)}>
              <span className="product-row-photo"><ProductPhoto app={app} product={product}/></span>
              <span className="product-row-info">
                <strong>{product.name}</strong>
                {soldOut ? <small className="product-row-availability">Agotado por hoy</small> : filter === 'vendidos' && sold.get(product.id) ? <small>{displayNumber(sold.get(product.id)!)} vendidos</small> : null}
              </span>
              {count ? <span className="product-row-count">{count}</span> : null}
              <b className="product-row-price">{money(product.price)}</b>
              <span className="add-circle" aria-hidden="true">{soldOut ? <Minus size={17}/> : <Plus size={17}/>}</span>
            </button>
          })}
        </div>}
  </section>
}

/* ----------------------------------------------------------------- Cajas */

type RegisterMovement = Omit<Movement, 'method'> & { method: MovementAccount; balanceAfter?: number }
type ManualMovementKind = 'ingreso' | 'gasto' | 'retiro'
type CashMovementAccount = Method | 'extra'

function isEditableCashMovement(movement: RegisterMovement): movement is Movement & { kind: ManualMovementKind } {
  if (movement.method === 'ganancia' || movement.method === 'extra' || movement.order_id || movement.transfer_id || movement.deleted_order_id) return false
  return (movement.kind === 'ingreso' && movement.amount > 0)
    || ((movement.kind === 'gasto' || movement.kind === 'retiro') && movement.amount < 0)
}

function gainWithdrawalMovements(transfers: AccountTransfer[]): (RegisterMovement & { method: 'ganancia' })[] {
  return transfers.filter(entry => entry.source_account === 'ganancia' && entry.target_account === 'retiro')
    .map(entry => ({
      id: 'gain-withdrawal:' + entry.id, business: 'palatto', amount: -entry.amount, method: 'ganancia',
      reason: 'Retiro de ganancias', kind: 'retiro', order_id: null, created_at: entry.created_at, actor: entry.actor,
    }))
}

function extraCashRegisterMovement(entry: ExtraMovement): RegisterMovement {
  return {
    id: 'extra:' + entry.id, business: 'palatto', method: 'extra', amount: entry.amount,
    kind: entry.kind === 'ajuste' ? 'correccion' : entry.kind,
    reason: entry.note || (entry.kind === 'ajuste' ? 'Ajuste de saldo extra' : movementKindLabel(entry.kind)),
    order_id: null, actor: entry.actor, created_at: entry.created_at, receipt: entry.receipt, balanceAfter: entry.balance_after,
  }
}

function MovementAmount({ movement, order }: { movement: RegisterMovement; order?: Order }) {
  const orderAmount = movement.kind === 'cobro' && order?.paid ? orderTotal(order) : null
  if (orderAmount !== null && orderAmount !== movement.amount) {
    return <span className="movement-amount-with-total">
      <b>{money(movement.amount)}</b>
      <small>Pedido completo · {money(orderAmount)}</small>
    </span>
  }
  return <b className={movement.amount < 0 ? 'negative' : 'positive'}>
    {movement.amount < 0 ? '−' : '+'}{money(Math.abs(movement.amount))}
  </b>
}

const movementFilterOptions = [
  { id: 'cobro', label: 'Cobros', icon: Banknote },
  { id: 'ingreso', label: 'Ingresos', icon: ArrowRight },
  { id: 'gasto', label: 'Gastos', icon: ShoppingBag },
  { id: 'retiro', label: 'Retiros', icon: ArrowDownLeft },
] as const

const shortMovementDate = new Intl.DateTimeFormat('es-EC', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

function MovementDatePicker({ range, today, apply, close }: {
  range: DateRange | null; today: string; apply: (range: DateRange) => void; close: () => void
}) {
  const [start, setStart] = useState(range?.start ?? '')
  const [end, setEnd] = useState(range?.end ?? '')
  const thisMonth = today.slice(0, 7) + '-01'
  const lastMonthEnd = shiftDay(thisMonth, -1)
  const lastMonthStart = lastMonthEnd.slice(0, 7) + '-01'
  const quickRanges = [
    { label: 'Este mes', start: thisMonth, end: today },
    { label: 'Mes anterior', start: lastMonthStart, end: lastMonthEnd },
  ]
  const valid = Boolean(start && end && start <= end && end <= today)
  return <Modal title="Filtrar por fechas" close={close} backdropClose>
    <form className="form-stack movement-date-picker" onSubmit={event => {
      event.preventDefault()
      if (valid) apply({ start, end })
    }}>
      <div className="movement-date-presets" role="group" aria-label="Rangos rápidos">
        {quickRanges.map(period => <button type="button" key={period.label} className="btn btn-ghost btn-sm"
          aria-pressed={start === period.start && end === period.end} onClick={() => { setStart(period.start); setEnd(period.end) }}>
          {period.label}
        </button>)}
      </div>
      <div className="movement-date-fields">
        <label>Desde<input type="date" required value={start} max={today} onChange={event => setStart(event.target.value)}/></label>
        <label>Hasta<input type="date" required value={end} max={today} onChange={event => setEnd(event.target.value)}/></label>
      </div>
      {start && end && start > end && <p className="alert alert-error" role="alert">La fecha final debe ser igual o posterior a la inicial.</p>}
      <button type="submit" className="btn btn-primary btn-block" disabled={!valid}>Aplicar fechas<Check size={17} aria-hidden="true"/></button>
    </form>
  </Modal>
}

function Cash({ app, hideAmounts, back, business = 'palatto', onSummary, onOrder, openPhoto }: { app: Restaurant; hideAmounts: boolean; back: () => void; business?: Business; onSummary: () => void; onOrder: (id: string) => void; openPhoto: (photo: ReceiptPhoto) => void }) {
  const ordersById = useMemo(() => new Map(app.data.orders.map(order => [order.id, order])), [app.data.orders])
  const profilesById = useMemo(() => new Map(app.data.profiles.map(profile => [profile.id, profile])), [app.data.profiles])
  const [form, setForm] = useState<'ingreso' | 'gasto' | 'retiro' | null>(null)
  const [repeatExpense, setRepeatExpense] = useState<RegisterMovement>()
  const [selected, setSelected] = useState<RegisterMovement | null>(null)
  const todayKey = dayKey(new Date())
  const archiveBefore = shiftDay(todayKey, -6)
  const [kinds, setKinds] = useState<Movement['kind'][]>([])
  const [methods, setMethods] = useState<CashMovementAccount[]>([])
  const [historyGrouping, setHistoryGrouping] = useState<HistoryGrouping>('day')
  const [archived, setArchived] = useState(false)
  const [historyRange, setHistoryRange] = useState<DateRange | null>(null)
  const [datePickerOpen, setDatePickerOpen] = useState(false)
  const [movementLimit, setMovementLimit] = useState(50)
  const [movementSearch, setMovementSearch] = useState('')
  const [movementSearchOpen, setMovementSearchOpen] = useState(false)
  const [transferMode, setTransferMode] = useState<'transferir' | 'retirar' | null>(null)
  const [extraAdjustment, setExtraAdjustment] = useState<ExtraBalance | null>(null)
  const reservedGain = gainBalance(app.data.accountTransfers)

  const cashOnly = business === 'carreta'
  const showExtra = !cashOnly && canCash(app.role, business)
  const showExtraMovements = methods.length === 0 || methods.includes('extra')
  const activeRange = archived ? historyRange : null
  const extra = useExtraCash(showExtra, showExtraMovements,
    activeRange?.start ?? (archived ? null : archiveBefore),
    activeRange?.end ?? (archived ? shiftDay(archiveBefore, -1) : null))
  const movements = useMemo(() => app.data.movements.filter(movement => movement.business === business && (!cashOnly || movement.method === 'efectivo')).sort((a, b) => b.created_at.localeCompare(a.created_at)), [app.data.movements, business, cashOnly])
  const registerMovements = useMemo(() => business === 'palatto'
    ? [...movements, ...gainWithdrawalMovements(app.data.accountTransfers), ...extra.rows.map(extraCashRegisterMovement)]
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
    : movements, [movements, business, app.data.accountTransfers, extra.rows])
  const query = movementSearch.trim()
  const visibleMovements = useMemo(() => {
    const matches = createMovementMatcher(query, hideAmounts)
    return registerMovements.filter(movement => {
      const date = dayKey(movement.created_at)
      const inPeriod = activeRange ? date >= activeRange.start && date <= activeRange.end : (date < archiveBefore) === archived
      return inPeriod
        && (!kinds.length || kinds.includes(isOrderVoid(movement) ? 'cobro' : movement.kind))
        && (!methods.length || (movement.method !== 'ganancia' && methods.includes(movement.method)))
        && (!query || matches(movement, movement.order_id ? ordersById.get(movement.order_id) : undefined,
          movement.actor ? profilesById.get(movement.actor)?.name : undefined))
    })
  }, [registerMovements, kinds, methods, query, archived, archiveBefore, activeRange, hideAmounts, ordersById, profilesById])
  const filterCount = kinds.length + methods.length
  const balances = useMemo(() => movements.reduce((result, movement) => ({ ...result, [movement.method]: result[movement.method] + movement.amount }), { efectivo: 0, transferencia: 0 }), [movements])
  const balance = (method: Method) => balances[method]

  const { prefetchReceipts } = app
  useEffect(() => {
    const paths = movements.map(movement => movement.receipt).filter((value): value is string => Boolean(value)).slice(0, 20)
    if (paths.length) void prefetchReceipts(paths)
  }, [movements, prefetchReceipts])

  function closeForm() {
    setForm(null)
    setRepeatExpense(undefined)
  }

  function openForm(next: 'ingreso' | 'gasto' | 'retiro') {
    setRepeatExpense(undefined)
    setForm(next)
    app.setError('')
  }

  function movementPhoto(movement: RegisterMovement): ReceiptPhoto {
    return {
      path: movement.receipt!,
      title: movement.reason,
      subtitle: `${movementKindLabel(movement.kind)} · ${money(Math.abs(movement.amount))}`,
      name: receiptName(movement.receipt!, `factura-${movement.reason}`),
    }
  }

  return <>
    <header className="cash-page-header">
      <nav aria-label="Navegación de caja">
        <button type="button" className="back-button" onClick={back}><ChevronLeft size={20} aria-hidden="true"/>Volver</button>
        <button type="button" className="back-button" onClick={onSummary}><BarChart3 size={18} aria-hidden="true"/>Resumen del día</button>
      </nav>
      <div className="drinks-title"><h1>{business === 'carreta' ? 'Caja de colas' : 'Caja'}</h1><span><WalletCards size={24} aria-hidden="true"/></span></div>
    </header>

    <section className="balance-card cash-page-balance" aria-label="Saldo de caja">
      <div className="balance-top"><span>Saldo total</span><span className="balance-state">Disponible</span></div>
      <strong>{money(cashOnly ? balance('efectivo') : balance('efectivo') + balance('transferencia'))}</strong>
      <div className={`balance-split ${cashOnly ? 'balance-split-cash-only' : ''} ${showExtra ? 'cash-split-with-extra' : ''}`}>
        <div className="cash-split-main">
          <span><PaymentMethodIcon method="efectivo"/>Efectivo<b>{money(balance('efectivo'))}</b></span>
          {!cashOnly && <span><PaymentMethodIcon method="transferencia"/>Transferencia<b>{money(balance('transferencia'))}</b></span>}
        </div>
        {showExtra && <div className="cash-split-extra">
          <span><WalletCards size={16} aria-hidden="true"/>Saldo extra</span>
          <b>{extra.fund ? money(extra.fund.balance) : '—'}</b>
          {extra.balanceFailed
            ? <button type="button" onClick={extra.reload}>Reintentar</button>
            : <button type="button" disabled={!extra.fund} onClick={() => setExtraAdjustment(extra.fund)}>Ajustar</button>}
        </div>}
      </div>
    </section>

    {!cashOnly && (canCash(app.role, business) ? <button type="button" className="gain-reserve-card gain-reserve-button" onClick={() => { app.setError(''); setTransferMode('retirar') }}>
      <span><WalletCards size={19} aria-hidden="true"/><span><strong>Ganancia</strong><small>Retirar ganancias</small></span></span>
      <b>{money(reservedGain)} <ArrowRight size={16} aria-hidden="true"/></b>
    </button> : <div className="gain-reserve-card">
      <span><WalletCards size={19} aria-hidden="true"/><span><strong>Ganancia</strong><small>Dinero apartado</small></span></span>
      <b>{money(reservedGain)}</b>
    </div>)}

    {canCash(app.role, business)
      ? <div className="cash-actions">
          <button className="cash-action in" onClick={() => openForm('ingreso')}><Plus size={20}/>Ingresar</button>
          <button className="cash-action expense" onClick={() => openForm('gasto')}><ShoppingBag size={20}/>Registrar gasto</button>
          <button className="cash-action out" onClick={() => openForm('retiro')}><ArrowDownLeft size={20}/>Retirar</button>
          {!cashOnly && <button className="cash-action reconcile" onClick={() => { app.setError(''); setTransferMode('transferir') }}><ArrowLeftRight size={20}/>Transferencias</button>}
        </div>
      : <p className="alert alert-info"><ShieldCheck size={17}/>Solo administración puede ajustar la caja. Los cobros entran automáticamente.</p>}

    <section className="stack cash-movements">
        <div className="section-top">
          <h2>Movimientos</h2>
          <div className="movement-date-tools">
            <span className="pill">{displayNumber(visibleMovements.length)}</span>
            <button type="button" className="icon-button" aria-label={movementSearchOpen ? 'Cerrar buscador' : 'Buscar movimientos'} aria-expanded={movementSearchOpen} aria-controls="movement-text-search" onClick={() => {
              setMovementSearchOpen(!movementSearchOpen)
              if (movementSearchOpen) { setMovementSearch(''); setMovementLimit(50) }
            }}><Search size={19} aria-hidden="true"/></button>
          </div>
        </div>
      <div id="movement-text-search" hidden={!movementSearchOpen}>
        {movementSearchOpen && <label className="search"><Search size={18} aria-hidden="true"/><input type="search" autoFocus value={movementSearch} onChange={event => { setMovementSearch(event.target.value); setMovementLimit(50) }} placeholder="Buscar por texto o importe" aria-label="Buscar movimientos por texto o importe"/></label>}
      </div>
      <div className="segmented" role="group" aria-label="Periodo de movimientos">
        <button type="button" className={!archived ? 'active' : ''} aria-pressed={!archived} onClick={() => { setArchived(false); setMovementLimit(50) }}>Últimos 7 días</button>
        <button type="button" className={archived ? 'active' : ''} aria-pressed={archived} onClick={() => { setArchived(true); setMovementLimit(50) }}>Historial</button>
      </div>
      {!cashOnly && <div className="movement-category-grid movement-account-grid" role="group" aria-label="Filtrar movimientos por cuenta">
        {(showExtra ? ['efectivo', 'transferencia', 'extra'] as const : ['efectivo', 'transferencia'] as const).map(method =>
          <button type="button" key={method} className="movement-category" aria-pressed={methods.includes(method)} onClick={() => {
            setMovementLimit(50)
            setMethods(values => values.includes(method) ? values.filter(value => value !== method) : [...values, method])
          }}>{method === 'extra' ? <WalletCards size={17} aria-hidden="true"/> : <PaymentMethodIcon method={method}/>}
            <span>{method === 'transferencia' ? 'Transferencia' : movementAccountLabels[method]}</span>
          </button>)}
      </div>}
      {archived && <div className="movement-history-tools">
        <HistoryGroupPicker value={historyGrouping} change={value => { setHistoryGrouping(value); setMovementLimit(50) }}/>
        <button type="button" className="movement-history-calendar" aria-label="Filtrar historial por fechas" aria-haspopup="dialog"
          data-active={Boolean(historyRange)} onClick={() => setDatePickerOpen(true)}>
          <CalendarDays size={19} aria-hidden="true"/><span>Fechas</span>
        </button>
        {historyRange && <div className="movement-history-range">
          <span>{shortMovementDate.formatRange(new Date(historyRange.start + 'T00:00:00Z'), new Date(historyRange.end + 'T00:00:00Z'))}</span>
          <button type="button" className="icon-button" aria-label="Quitar filtro de fechas" onClick={() => { setHistoryRange(null); setMovementLimit(50) }}><X size={16} aria-hidden="true"/></button>
        </div>}
      </div>}
      <details className="movement-controls">
        <summary className="movement-filter-summary"><ListFilter size={20} aria-hidden="true"/>Filtros {filterCount > 0 && <span className="pill">{filterCount}</span>}<ChevronRight className="movement-filter-indicator" size={18} aria-hidden="true"/></summary>
        <div className="movement-filter-panel">
          <fieldset>
            <legend>Tipo de movimiento</legend>
            <div className="movement-category-grid">
              {movementFilterOptions.map(({ id, label, icon: Icon }) => <button type="button" key={id} className="movement-category" aria-pressed={kinds.includes(id)} onClick={() => { setMovementLimit(50); setKinds(values => values.includes(id) ? values.filter(value => value !== id) : [...values, id]) }}><Icon size={17} aria-hidden="true"/><span>{label}</span></button>)}
              {showExtra && <button type="button" className="movement-category" aria-pressed={kinds.includes('correccion')} onClick={() => {
                setMovementLimit(50)
                setKinds(values => values.includes('correccion') ? values.filter(value => value !== 'correccion') : [...values, 'correccion'])
              }}><Pencil size={17} aria-hidden="true"/><span>Ajustes</span></button>}
            </div>
          </fieldset>
          {filterCount > 0 && <button type="button" className="link-button" onClick={() => { setKinds([]); setMethods([]); setMovementLimit(50) }}>Restablecer filtros</button>}
        </div>
      </details>
      {extra.historyFailed && <p className="alert alert-error" role="alert">No se cargaron los movimientos de Saldo extra. <button type="button" className="link-button" onClick={extra.reload}>Reintentar</button></p>}
      {!visibleMovements.length && extra.historyLoading ? <p role="status">Cargando movimientos…</p> : !visibleMovements.length
        ? <p className="empty-line">{query ? 'No encontramos movimientos que coincidan con la búsqueda.' : 'No hay movimientos para este periodo y estos filtros.'}</p>
        : <ul className="movement-list">
            {visibleMovements.slice(0, movementLimit).map((movement, index) => {
              const photo = movement.receipt ? movementPhoto(movement) : null
              const grouping = archived ? historyGrouping : 'day'
              const date = historyGroup(dayKey(movement.created_at), grouping)
              const previousDate = index > 0 ? historyGroup(dayKey(visibleMovements[index - 1].created_at), grouping) : null
              const actor = movement.actor ? profilesById.get(movement.actor) : undefined
              return <Fragment key={movement.id}>
                {date !== previousDate && <li className="movement-date-separator"><span>{archived ? historyGroupLabel(date, grouping) : movementDayLabel(date)}</span></li>}
                <li className="movement">
                  <button type="button" className="movement-open" onClick={() => setSelected(movement)} aria-label={`Ver detalle de ${movement.reason}`}>
                    <span className={`movement-icon ${movement.amount < 0 ? 'out' : ''}`}>{movement.amount < 0 ? <ArrowUpRight size={18}/> : <ArrowRight size={18}/>}</span>
                    <div><strong>{movement.reason}</strong><small>{movementKindLabel(movement.kind)} · {dateTime(movement.created_at)} · {movementAccountLabels[movement.method]}</small>{actor && <small className="movement-actor"><span className="actor-avatar">{actor.avatar_path ? <img src={app.profilePhotoUrl(actor.avatar_path)} alt=""/> : actor.name.slice(0,1)}</span>{actor.name}</small>}</div>
                    {photo && <span className="movement-photo-indicator" title="Tiene foto adjunta" aria-hidden="true"><ImageIcon size={16}/></span>}
                    <MovementAmount movement={movement} order={movement.order_id ? ordersById.get(movement.order_id) : undefined}/>
                  </button>
                </li>
              </Fragment>
            })}
          </ul>}
      {visibleMovements.length > movementLimit && <button type="button" className="btn btn-ghost" onClick={() => setMovementLimit(limit => limit + 50)}>Cargar más movimientos</button>}
    </section>

    {datePickerOpen && <MovementDatePicker range={historyRange} today={todayKey} close={() => setDatePickerOpen(false)} apply={range => {
      setHistoryRange(range)
      setMovementLimit(50)
      setDatePickerOpen(false)
    }}/>}

    {form && <CashMovementForm key={form} app={app} business={business} cashOnly={cashOnly} form={form} initial={repeatExpense} close={closeForm}
      extra={showExtra && extra.fund && !extra.balanceFailed ? { fund: extra.fund, save: extra.save } : undefined}/>}
    {extraAdjustment && <ExtraCashAdjustment fund={extraAdjustment} close={() => setExtraAdjustment(null)} save={extra.save}/>}

    {transferMode === 'transferir' && <CashTransfers app={app} balances={{ efectivo: balance('efectivo'), transferencia: balance('transferencia'), ganancia: reservedGain }} close={() => setTransferMode(null)}/>}
    {transferMode === 'retirar' && <GainWithdrawal app={app} available={reservedGain} close={() => setTransferMode(null)}/>}

    {selected && <MovementDetail app={app} movement={registerMovements.find(movement => movement.id === selected.id) ?? selected} close={() => setSelected(null)} onOrder={onOrder} onReceipt={photo => { setSelected(null); openPhoto(photo) }}
      onRepeat={movement => { openForm('gasto'); setRepeatExpense(movement); setSelected(null) }}/>}
  </>
}

function CashMethodOptions({ method, onChange, label, transferLabel = cashAccountLabels.transferencia, disabled, onExtra }: {
  method: CashMovementAccount
  onChange: (method: Method) => void
  label: string
  transferLabel?: string
  disabled?: boolean
  onExtra?: () => void
}) {
  return <div className="segmented segmented-lg payment-options" role="group" aria-label={label}>
    {(['efectivo', 'transferencia'] as const).map(option => <button
      type="button"
      key={option}
      className={method === option ? 'active' : undefined}
      aria-pressed={method === option}
      disabled={disabled}
      onClick={() => onChange(option)}
    >
      <PaymentMethodIcon method={option}/><span>{option === 'transferencia' ? transferLabel : cashAccountLabels.efectivo}</span>
    </button>)}
    {onExtra && <button type="button" className={method === 'extra' ? 'active' : undefined}
      aria-pressed={method === 'extra'} onClick={onExtra} disabled={disabled}><WalletCards size={18} aria-hidden="true"/><span>Saldo extra</span></button>}
  </div>
}

function GainWithdrawal({ app, available, close }: { app: Restaurant; available: number; close: () => void }) {
  const [amount, setAmount] = useState('')
  const [review, setReview] = useState(false)
  const request = useRef<{ amount: number; id: string } | null>(null)
  const value = cents(amount)
  const valid = Number.isSafeInteger(value) && value > 0 && value <= available && value <= 100_000_000
  const withdrawals = app.data.accountTransfers.filter(entry => entry.source_account === 'ganancia' && entry.target_account === 'retiro')
    .sort((a, b) => b.created_at.localeCompare(a.created_at))

  return <Modal title="Retirar ganancias" close={() => { if (!app.busy) close() }} page>
    <div className="form-stack">
      <div className="gain-withdrawal-total"><span>Disponible en Ganancia</span><strong>{money(available)}</strong></div>
      <form className="form-stack" onSubmit={async event => {
        event.preventDefault()
        if (!valid || app.busy) return
        if (!review) { setReview(true); return }
        if (request.current?.amount !== value) request.current = { amount: value, id: crypto.randomUUID() }
        if (await app.transferFunds(request.current.id, 'ganancia', 'retiro', value)) {
          request.current = null
          setAmount('')
          setReview(false)
        }
      }}>
        {review ? <p>¿Confirmas el retiro de <strong>{money(value)}</strong> de Ganancia?</p> : <div className="gain-withdrawal-fields">
          <label>Importe ($)<input type="number" inputMode="decimal" min="0.01" max={Math.min(available, 100_000_000) / 100} step="0.01" required value={amount} onChange={event => setAmount(event.target.value)} placeholder="0.00" disabled={available <= 0}/></label>
          <button type="button" className="btn btn-ghost" disabled={available <= 0 || available > 100_000_000} onClick={() => setAmount((available / 100).toFixed(2))}>Retirar todo</button>
        </div>}
        {value > available && <p className="alert alert-error" role="alert">El importe supera la ganancia disponible.</p>}
        {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
        <button className="btn btn-primary btn-block" disabled={!valid || app.busy}>{app.busy ? 'Registrando…' : review ? 'Confirmar retiro' : 'Revisar retiro'}</button>
        {review && <button type="button" className="btn btn-ghost" disabled={app.busy} onClick={() => { app.setError(''); setReview(false) }}>Cambiar importe</button>}
      </form>
      <section className="gain-withdrawal-history">
        <h2>Retiros de ganancias</h2>
        {withdrawals.length ? <ul>{withdrawals.map(entry => <li key={entry.id}><time dateTime={entry.created_at}>{dateTime(entry.created_at)}</time><strong>{money(entry.amount)}</strong></li>)}</ul> : <p className="muted">Todavía no hay retiros registrados.</p>}
      </section>
    </div>
  </Modal>
}

function CashTransfers({ app, balances, close }: { app: Restaurant; balances: Record<CashAccount, number>; close: () => void }) {
  const [method, setMethod] = useState<Method>('efectivo')
  const [fromGain, setFromGain] = useState(false)
  const [amount, setAmount] = useState('')
  const references = useRef(new Map<string, string>())
  const from = fromGain ? 'ganancia' : method
  const to = fromGain ? method : 'ganancia'
  const value = cents(amount)
  const valid = Number.isSafeInteger(value) && value > 0 && value <= 100_000_000 && value <= balances[from]
  const direction = cashAccountLabels[from] + ' → ' + cashAccountLabels[to]
  const gainAccount = <div className="account-transfer-gain"><WalletCards size={19} aria-hidden="true"/>Ganancia</div>
  const cashAccounts = <CashMethodOptions method={method} onChange={setMethod} label={fromGain ? 'Cuenta de destino' : 'Cuenta de origen'} disabled={app.busy}/>

  return <Modal title="Transferencias entre cuentas" close={() => { if (!app.busy) close() }} page>
    <form className="form-stack" onSubmit={async event => {
      event.preventDefault()
      if (!valid || app.busy) return
      const key = [from, to, value].join(':')
      const reference = references.current.get(key) ?? crypto.randomUUID()
      references.current.set(key, reference)
      if (await app.transferFunds(reference, from, to, value)) close()
    }}>
      <div className="account-transfer-route">
        <div className="account-transfer-leg">
          <small>Origen</small>
          {fromGain ? gainAccount : cashAccounts}
        </div>
        <button type="button" className="btn account-transfer-swap" disabled={app.busy} onClick={() => setFromGain(previous => !previous)}>
          <ArrowUpDown size={18} aria-hidden="true"/>Intercambiar
        </button>
        <div className="account-transfer-leg">
          <small>Destino</small>
          {fromGain ? cashAccounts : gainAccount}
        </div>
        <p className="account-transfer-direction" role="status">{direction}</p>
      </div>
      <label>Importe ($)<input type="number" disabled={app.busy} min="0.01" max="1000000" step="0.01" inputMode="decimal" required value={amount} onChange={event => setAmount(event.target.value)} placeholder="0.00"/></label>
      {value > balances[from] && value > 0 && <p className="alert alert-error">El importe supera el saldo disponible de {cashAccountLabels[from]} ({money(balances[from])}).</p>}
      {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
      <button className="btn btn-primary btn-block" disabled={!valid || app.busy}>{app.busy ? 'Registrando…' : 'Transferir'}</button>
    </form>
  </Modal>
}

function CashMovementForm({ app, business, cashOnly, form, close, initial, editing, extra }: {
  app: Restaurant; business: Business; cashOnly: boolean; form: ManualMovementKind; close: () => void; initial?: RegisterMovement; editing?: Movement
  extra?: { fund: ExtraBalance; save: SaveExtraCash }
}) {
  const original = editing ?? initial
  const [kind, setKind] = useState(form)
  const [method, setMethod] = useState<CashMovementAccount>(
    original?.method === 'extra' && !cashOnly ? 'extra' : original?.method === 'transferencia' && !cashOnly ? 'transferencia' : 'efectivo')
  const [amount, setAmount] = useState(original ? (Math.abs(original.amount) / 100).toFixed(2) : '')
  const [reason, setReason] = useState(original?.reason ?? '')
  const [receipt, setReceipt] = useState<string | null>(editing?.receipt ?? null)
  const [receiptState, setReceiptState] = useState<ReceiptUploadState>('idle')
  const [extraBusy, setExtraBusy] = useState(false)
  const [extraError, setExtraError] = useState('')
  const [extraRevision, setExtraRevision] = useState<number | null>(original?.method === 'extra' ? extra?.fund.revision ?? null : null)
  const busy = app.busy || extraBusy
  const correctingExpense = editing?.kind === 'gasto' && kind === 'gasto'
  const requiresReceipt = method === 'transferencia'
    && (!editing || (editing.method !== method ? !correctingExpense : Boolean(editing.receipt)))
  const validReceipt = receiptState === 'idle' && (!requiresReceipt || Boolean(receipt))
  const references = useRef(new Map<string, string>())
  const title = editing ? 'Editar movimiento' : kind === 'ingreso' ? 'Ingresar dinero' : kind === 'gasto' ? 'Registrar gasto' : 'Retirar de caja'
  return <Modal title={title} close={() => { if (!busy) close() }} page>
    <form className="form-stack" onSubmit={async event => {
      event.preventDefault()
      if (busy || !validReceipt) return
      const value = cents(amount)
      if (!Number.isSafeInteger(value) || value <= 0 || value > 100_000_000 || (method !== 'extra' && reason.trim().length < 3)) return
      if (method === 'extra') {
        if (!extra || extraRevision === null || editing) return
        const attachment = kind === 'gasto' ? receipt : null
        const key = JSON.stringify(['extra', extraRevision, kind, value, reason.trim(), attachment])
        const id = references.current.get(key) ?? crypto.randomUUID()
        references.current.set(key, id)
        setExtraBusy(true)
        setExtraError('')
        try {
          await extra.save(id, extraRevision, kind, value, reason, attachment)
          close()
        } catch (error) {
          setExtraError(error && typeof error === 'object' && 'message' in error ? String(error.message) : 'No se pudo guardar.')
        } finally {
          setExtraBusy(false)
        }
        return
      }
      const signedAmount = kind === 'ingreso' ? value : -value
      if (editing) {
        if (await app.editCashMovement(editing, signedAmount, method, reason, kind, receipt)) close()
        return
      }
      const attachment = kind === 'gasto' || requiresReceipt ? receipt : null
      const key = JSON.stringify([business, signedAmount, method, reason.trim(), kind, attachment])
      const reference = references.current.get(key) ?? crypto.randomUUID()
      references.current.set(key, reference)
      const saved = await app.cash(reference, business, signedAmount, method, reason, kind, attachment)
      if (saved) close()
    }}>
      {editing && <fieldset className="stack">
        <legend>Tipo de movimiento</legend>
        <div className="segmented">
          {(['ingreso', 'gasto', 'retiro'] as const).map(option => <button type="button" key={option}
            className={kind === option ? 'active' : ''} aria-pressed={kind === option} onClick={() => setKind(option)} disabled={app.busy}>
            {movementKindLabel(option)}
          </button>)}
        </div>
      </fieldset>}
      <label>Importe ($)<input type="number" inputMode="decimal" step="0.01" min="0.01" max="1000000" required value={amount} onChange={event => setAmount(event.target.value)} placeholder="0.00" autoFocus/></label>
      {!cashOnly && <div className="form-stack">
        <span>{extra && !editing ? 'Cuenta' : 'Medio de pago'}</span>
        <CashMethodOptions method={method} onChange={next => {
          setMethod(next)
          setExtraError('')
          if (!correctingExpense && editing?.method === 'efectivo' && next === 'transferencia' && receipt === editing.receipt) setReceipt(null)
          setReceiptState('idle')
        }} label={extra && !editing ? 'Cuenta' : 'Medio de pago'}
          transferLabel={extra && !editing ? 'Transferencia' : kind === 'retiro' && !editing ? undefined : 'Transferencias'}
          onExtra={extra && !editing ? () => {
            if (method !== 'extra' || extraRevision === null) setExtraRevision(extra.fund.revision)
            setExtraError('')
            setMethod('extra')
          } : undefined}
          disabled={receiptState === 'uploading' || busy}/>
      </div>}
      {method === 'extra' && extra && <p>Saldo extra disponible <strong>{money(extra.fund.balance)}</strong></p>}
      <label>{method === 'extra' ? 'Nota (opcional)' : 'Motivo'}<textarea rows={2} required={method !== 'extra'} minLength={method === 'extra' ? undefined : 3} maxLength={method === 'extra' ? 200 : 450}
        value={reason} onChange={event => setReason(event.target.value)} placeholder={kind === 'ingreso' ? 'Fondo para dar suelto' : kind === 'gasto' ? 'Compra de hielo, proveedor…' : 'Retiro del dueño'}/></label>
      {(editing || kind === 'gasto' || requiresReceipt) && <ReceiptUpload app={app} value={receipt} onChange={setReceipt}
        title={method === 'transferencia' ? 'Subir comprobante' : 'Subir factura'} uploadedLabel={method === 'transferencia' ? 'Comprobante cargado' : 'Factura cargada'}
        onUploadState={setReceiptState} optional={!requiresReceipt}/>}
      {(method === 'extra' ? extraError : app.error) && <p className="alert alert-error" role="alert">{method === 'extra' ? extraError : app.error}</p>}
      <button className="btn btn-primary btn-lg btn-block" disabled={busy || !validReceipt || (method === 'extra' && (!extra || extraRevision === null))}>{busy ? 'Guardando…' : receiptState === 'uploading' ? 'Subiendo foto…' : editing ? 'Guardar cambios' : title}<Check size={18}/></button>
    </form>
  </Modal>
}

function PaymentAmounts({ movements, amounts }: { movements: Movement[]; amounts?: Record<Method, number> }) {
  const cash = amounts?.efectivo ?? movements.filter(entry => entry.method === 'efectivo').reduce((sum, entry) => sum + entry.amount, 0)
  const transfer = amounts?.transferencia ?? movements.filter(entry => entry.method === 'transferencia').reduce((sum, entry) => sum + entry.amount, 0)
  return <dl className="payment-amounts" aria-label="Importes del cobro">
    <div><dt><PaymentMethodIcon method="efectivo"/>Efectivo</dt><dd>{money(cash)}</dd></div>
    <div><dt><PaymentMethodIcon method="transferencia"/>Banco Pichincha</dt><dd>{money(transfer)}</dd></div>
  </dl>
}

function MovementDetail({ app, movement, close, onOrder, onReceipt, onRepeat }: { app: Restaurant; movement: RegisterMovement; close: () => void; onOrder: (id: string) => void; onReceipt: (photo: ReceiptPhoto) => void; onRepeat?: (movement: RegisterMovement) => void }) {
  const [editing, setEditing] = useState<(Movement & { kind: ManualMovementKind }) | null>(null)
  const order = movement.order_id ? app.data.orders.find(item => item.id === movement.order_id) : undefined
  const actor = movement.actor ? app.data.profiles.find(person => person.id === movement.actor) : undefined
  const { prefetchReceipts } = app
  useEffect(() => {
    if (movement.receipt) void prefetchReceipts([movement.receipt])
  }, [movement.receipt, prefetchReceipts])
  const linkedMovements = order && (movement.kind === 'cobro' || movement.kind === 'correccion')
    ? app.data.movements.filter(entry => entry.order_id === order.id)
    : []
  const corrected = order && correctedOrderPayments(linkedMovements).get(order.id)
  const orderCharges = movement.kind === 'cobro' ? linkedMovements.filter(isOrderCharge) : []
  const recordedTotal = orderCharges.reduce((sum, entry) => sum + entry.amount, 0)
  const photo: ReceiptPhoto | null = movement.receipt
    ? {
        path: movement.receipt,
        title: movement.reason,
        subtitle: `${movementKindLabel(movement.kind)} · ${money(Math.abs(movement.amount))}`,
        name: receiptName(movement.receipt, `factura-${movement.reason}`),
      }
    : null
  if (editing) return <CashMovementForm app={app} business={editing.business} cashOnly={false} form={editing.kind} editing={editing}
    close={() => { app.setError(''); setEditing(null) }}/>
  const canEdit = canCash(app.role, movement.business) && isEditableCashMovement(movement)
  return <Modal title={movement.method === 'ganancia' ? movement.reason : movementKindLabel(movement.kind)} close={close} page>
    <div className="movement-detail">
      <div className={`movement-detail-total ${movement.amount < 0 ? 'negative' : 'positive'}`}>
        <small>{movement.method === 'ganancia' ? 'Retirado de Ganancia' : movement.method === 'extra' ? 'Saldo extra' : movement.amount < 0 ? 'Salida de caja' : 'Entrada a caja'}</small>
        <strong>{(movement.amount < 0 ? '−' : '+') + money(Math.abs(movement.amount))}</strong>
      </div>
      <dl className="movement-detail-list">
        <div><dt>Motivo</dt><dd>{movement.reason}</dd></div>
        {movement.method === 'ganancia' || movement.method === 'extra' ? <div><dt>Cuenta</dt><dd>{movementAccountLabels[movement.method]}</dd></div>
          : <div><dt>Medio de pago</dt><dd><PaymentMethodTag method={movement.method}/></dd></div>}
        {movement.balanceAfter !== undefined && <div><dt>Saldo después del movimiento</dt><dd>{money(movement.balanceAfter)}</dd></div>}
        <div><dt>Fecha</dt><dd>{dateTime(movement.created_at)}</dd></div>
        {actor && <div><dt>Registrado por</dt><dd>{actor.name}</dd></div>}
        {order && <div><dt>Pedido</dt><dd>#{number(order.number)} · {order.customer}</dd></div>}
        {order && <div><dt>Total del pedido</dt><dd>{money(orderTotal(order))}</dd></div>}
      </dl>
      {(corrected || (order?.mixed_payment && orderCharges.length > 0)) && <PaymentAmounts movements={orderCharges} amounts={corrected}/>}
      {orderCharges.length > 1 && <section aria-label="Desglose del cobro" className="stack">
        <h3>{corrected ? 'Cobros originales' : 'Desglose del cobro'}</h3>
        <dl className="movement-detail-list">
          {orderCharges.map(entry => <div key={entry.id}>
            <dt>{entry.business === 'carreta' ? 'Ventas de bebidas' : 'Caja Palatto'} · <PaymentMethodIcon method={entry.method}/> {entry.method === 'efectivo' ? 'Efectivo' : 'Banco Pichincha'}</dt>
            <dd>{money(entry.amount)}</dd>
          </div>)}
          <div><dt>Total registrado en caja</dt><dd>{money(recordedTotal)}</dd></div>
        </dl>
      </section>}
      {order && <button className="btn btn-primary btn-block" onClick={() => { close(); onOrder(order.id) }}><Receipt size={17}/>Ver pedido #{number(order.number)}</button>}
      {canEdit && <button type="button" className="btn btn-primary btn-block" onClick={() => { app.setError(''); setEditing(movement) }}><Pencil size={17}/>Editar movimiento</button>}
      {movement.kind === 'gasto' && !movement.order_id && canCash(app.role, movement.business) && onRepeat &&
        <button type="button" className="btn btn-ghost btn-block" onClick={() => onRepeat(movement)}><RefreshCw size={17}/>Repetir gasto</button>}
      {photo && <div className="receipt-attachment-card">
        <button type="button" className="receipt-attachment" onClick={() => onReceipt(photo)}>
          <ReceiptPreviewThumb app={app} path={photo.path} alt={`Factura de ${movement.reason}`}/>
          <span className="receipt-attachment-copy"><strong>{movement.method === 'transferencia' ? 'Comprobante de transferencia' : 'Factura del movimiento'}</strong><small>Ver foto completa</small></span>
          <ArrowRight size={16}/>
        </button>
        <button type="button" className="receipt-attachment-download" onClick={() => void app.downloadReceipt(photo.path, photo.name)} aria-label="Descargar foto de la factura" title="Descargar foto">
          <Download size={16}/><span>Descargar</span>
        </button>
      </div>}
    </div>
  </Modal>
}

function DailySummary({ app, onOrder, openPhoto }: { app: Restaurant; onOrder: (id: string) => void; openPhoto: (photo: ReceiptPhoto) => void }) {
  const [selectedMovement, setSelectedMovement] = useState<string | null>(null)
  const [selectedDay, setSelectedDay] = useState<string | null>(null)
  const todayKey = dayKey(new Date())
  const summaryDay = selectedDay ?? todayKey
  const isToday = summaryDay === todayKey
  const yesterday = shiftDay(todayKey, -1)
  const summary = useMemo(() => dailyCashSummary(app.data.movements, app.data.orders, summaryDay), [app.data.movements, app.data.orders, summaryDay])
  const { balances, collected, expenses } = summary
  const dates = new Set(Array.from({ length: 7 }, (_, index) => shiftDay(todayKey, -index)))
  for (const date of summary.dates) if (date <= todayKey) dates.add(date)
  const withdrawals = gainWithdrawalMovements(app.data.accountTransfers).filter(movement => {
    const date = dayKey(movement.created_at)
    if (date <= todayKey) dates.add(date)
    return date === summaryDay
  })
  const movements = [...withdrawals, ...summary.activity]
  movements.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
  const selected = movements.find(movement => movement.id === selectedMovement)
  const sales = collected.efectivo + collected.transferencia
  const available = balances.efectivo + balances.transferencia
  const profiles = new Map(app.data.profiles.map(profile => [profile.id, profile.name]))
  const dateFormat = new Intl.DateTimeFormat('es-EC', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const availableDays = [...dates].sort((a, b) => b.localeCompare(a))

  return <div className="daily-summary-page">
    <header className="daily-sheet-heading">
      <h1>Resumen del día</h1>
      <label className="daily-sheet-date">
        <CalendarDays size={16} aria-hidden="true"/>
        <select aria-label="Fecha del resumen" value={summaryDay} onChange={event => {
          const date = event.target.value
          setSelectedDay(date === todayKey ? null : date)
          setSelectedMovement(null)
        }}>
          {availableDays.map(date => <option key={date} value={date}>{displayNumericText(
            (date === todayKey ? 'Hoy · ' : date === yesterday ? 'Ayer · ' : '') + dateFormat.format(new Date(date + 'T12:00:00Z'))
          )}</option>)}
        </select>
      </label>
    </header>
    <section className="daily-sheet-totals" aria-label="Ventas y caja">
      <div>
        <h2>{isToday ? 'Vendido hoy' : 'Vendido ese día'}</h2><strong>{money(sales)}</strong>
        <PaymentBreakdown amounts={collected}/>
      </div>
      <div>
        <h2>{isToday ? 'Saldo total disponible' : 'Saldo al cierre del día'}</h2><strong>{money(available)}</strong>
        <PaymentBreakdown amounts={balances}/>
      </div>
    </section>
    <dl className="daily-sheet-result">
      <div><dt>{isToday ? 'Gastado hoy' : 'Gastado ese día'}</dt><dd>{money(expenses)}</dd></div>
      <div><dt>{isToday ? 'Retirado de Ganancia hoy' : 'Retirado de Ganancia ese día'}</dt><dd>{money(withdrawals.reduce((sum, movement) => sum - movement.amount, 0))}</dd></div>
    </dl>
    <section className="daily-sheet-activity" aria-labelledby="daily-activity-title">
      <header><h2 id="daily-activity-title">Movimientos del día</h2><span>{displayNumber(movements.length)}</span></header>
      {movements.length ? <ul>
        {movements.map(movement => {
          const Direction = movement.amount < 0 ? ArrowUpRight : ArrowDownLeft
          const flow = movement.amount < 0 ? 'out' : movement.amount > 0 ? 'in' : undefined
          const actor = movement.actor ? profiles.get(movement.actor) : undefined
          return <li key={movement.id}><button type="button" className="daily-sheet-movement-open" data-flow={flow} onClick={() => setSelectedMovement(movement.id)}>
            <span className="daily-sheet-direction"><Direction size={18} aria-hidden="true"/></span>
            <span className="daily-sheet-movement-info">
              <strong>{movement.reason || movementKindLabel(movement.kind)}</strong>
              <small>{movementKindLabel(movement.kind)} · <time dateTime={movement.created_at}>{displayNumericText(new Date(movement.created_at).toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit', timeZone: TZ }))}</time>{actor && (' · ' + actor)}</small>
            </span>
            <span className="daily-sheet-movement-value">
              <strong>{movement.amount > 0 && '+'}{money(movement.amount)}</strong>
              {movement.method === 'ganancia' ? <small>Ganancia</small> : <>
                <PaymentMethodTag method={movement.method} label={false}/>
                <span className="sr-only">{cashAccountLabels[movement.method]}</span>
              </>}
            </span>
          </button></li>
        })}
      </ul> : <p className="daily-sheet-empty">{isToday ? 'Todavía no hay movimientos registrados hoy.' : 'Ese día no tiene movimientos registrados.'}</p>}
    </section>
    {selected && <MovementDetail app={app} movement={selected} close={() => setSelectedMovement(null)} onOrder={onOrder} onReceipt={photo => { setSelectedMovement(null); openPhoto(photo) }}/>}
  </div>
}

function PaymentBreakdown({ amounts }: { amounts: Record<Method, number> }) {
  return <dl className="payment-breakdown">
    {(['efectivo', 'transferencia'] as const).map(method => <div key={method}>
      <dt><PaymentMethodTag method={method}/></dt><dd>{money(amounts[method])}</dd>
    </div>)}
  </dl>
}

/* ------------------------------------------------------------------ Menú */

function MenuProduct({ app, product, soldOut, exiting, toggleAvailability, open }: {
  app: Restaurant; product: Product; soldOut: boolean; exiting: boolean;
  toggleAvailability: () => void; open: () => void
}) {
  const swipe = useRef<{ x: number; y: number; id: number; threshold: number; dragging: boolean } | null>(null)
  const suppressClick = useRef(false)
  const row = useRef<HTMLLIElement>(null)
  const editable = canMenu(app.role)
  const pending = app.productAvailabilityPending(product.id)
  const canSwipe = editable && product.active && !pending && !exiting

  function clearDrag() {
    row.current?.classList.remove('is-dragging', 'is-armed')
    row.current?.style.removeProperty('--menu-swipe-x')
    row.current?.style.removeProperty('--menu-swipe-progress')
  }
  function cancelSwipe() {
    if (!swipe.current) return
    swipe.current = null
    clearDrag()
  }
  useEffect(() => {
    if (!exiting) clearDrag()
  }, [exiting])

  return <li ref={row} className={`menu-product${canSwipe ? ' can-swipe' : ''}${exiting ? ' is-exiting' : ''}${soldOut ? ' swipe-to-enable' : ''}`}
    onClickCapture={event => {
      if (!suppressClick.current || event.detail === 0) return
      suppressClick.current = false
      event.preventDefault()
      event.stopPropagation()
    }}
    onDragStart={event => { if (canSwipe) event.preventDefault() }}
    onPointerDown={event => {
      if (!canSwipe || !event.isPrimary || event.button !== 0) return
      suppressClick.current = false
      swipe.current = {
        x: event.clientX, y: event.clientY, id: event.pointerId, dragging: false,
        threshold: Math.max(56, Math.min(90, event.currentTarget.clientWidth * .24)),
      }
    }}
    onPointerMove={event => {
      const start = swipe.current
      if (!start || start.id !== event.pointerId) return
      const distance = start.x - event.clientX
      const vertical = Math.abs(event.clientY - start.y)
      if (!start.dragging) {
        if ((vertical > 10 && vertical >= Math.abs(distance)) || distance < -10) { cancelSwipe(); return }
        if (distance < 9 || distance < vertical * 1.2) return
        start.dragging = true
        suppressClick.current = true
        // Touch pointers already have implicit capture on the pressed element.
        if (event.pointerType === 'mouse') event.currentTarget.setPointerCapture(event.pointerId)
      }
      const progress = Math.max(0, Math.min(1, distance / start.threshold))
      event.currentTarget.classList.add('is-dragging')
      event.currentTarget.classList.toggle('is-armed', distance >= start.threshold)
      event.currentTarget.style.setProperty('--menu-swipe-progress', String(progress))
      event.currentTarget.style.setProperty('--menu-swipe-x', `-${Math.max(0, Math.min(event.currentTarget.clientWidth, distance))}px`)
    }}
    onPointerUp={event => {
      const start = swipe.current
      if (!start || start.id !== event.pointerId) return
      if (!canSwipe || !start.dragging || start.x - event.clientX < start.threshold) { cancelSwipe(); return }
      swipe.current = null
      event.currentTarget.classList.remove('is-dragging')
      toggleAvailability()
    }}
    onPointerCancel={cancelSwipe}
    onLostPointerCapture={event => { if (event.target === event.currentTarget) cancelSwipe() }}
    onPointerLeave={event => { if (event.pointerType === 'mouse' && !swipe.current?.dragging) cancelSwipe() }}>
    {(canSwipe || exiting) && <span className="menu-swipe-hint" aria-hidden="true">
      {soldOut ? <Check size={18}/> : <Minus size={18}/>}
      <span className="menu-swipe-label">{soldOut ? 'Habilitar' : 'Agotar'}</span>
      <span className="menu-swipe-armed-label">{soldOut ? 'Soltar para habilitar' : 'Soltar para agotar'}</span>
    </span>}
    <button type="button" className={`menu-row ${product.active ? '' : 'is-hidden'}`}
      aria-label={`Ver detalles de ${product.name}`} aria-haspopup="dialog"
      aria-keyshortcuts={canSwipe ? 'ArrowLeft' : undefined} disabled={exiting} onClick={open}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' || event.repeat || !canSwipe) return
        event.preventDefault()
        toggleAvailability()
      }}>
      <ProductPhoto app={app} product={product}/>
      <span className="menu-info">
        <strong>{product.name}</strong>
        <small>{soldOut ? 'Agotado por hoy' : !product.active ? 'Oculto' : product.is_drink ? 'Agua o cola' : 'Comida'}{!soldOut && product.active && product.takeaway_fee ? ` · +${money(product.takeaway_fee)} para llevar` : ''}</small>
      </span>
      <b className="menu-price">{money(product.price)}</b>
      <ChevronRight className="menu-row-chevron" size={17} aria-hidden="true"/>
    </button>
  </li>
}

function Menu({ app }: { app: Restaurant }) {
  const [editing, setEditing] = useState<Product | null>(null)
  const [deleting, setDeleting] = useState<Product | null>(null)
  const [productDetailId, setProductDetailId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [exiting, setExiting] = useState(new Map<string, boolean>())
  const exitTimers = useRef(new Map<string, number>())
  const blank: Product = { id: '', name: '', price: 0, business: 'palatto', category: 'General', active: true, is_drink: false }
  const products = app.data.products.filter(product => product.name.toLowerCase().includes(search.trim().toLowerCase()))
  const day = dayKey(new Date())
  const productDetail = app.data.products.find(product => product.id === productDetailId)
  const soldOut = products.filter(product => product.active && (exiting.get(product.id) ?? product.sold_out_on === day))
  const soldOutIds = new Set(soldOut.map(product => product.id))
  const menuProducts = products.filter(product => !soldOutIds.has(product.id))
  useEffect(() => {
    const timers = exitTimers.current
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer)
      timers.clear()
    }
  }, [])

  function toggleAvailability(id: string, wasSoldOut: boolean) {
    if (exitTimers.current.has(id)) return
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setExiting(current => new Map(current).set(id, wasSoldOut))
      exitTimers.current.set(id, window.setTimeout(() => {
        exitTimers.current.delete(id)
        setExiting(current => {
          const next = new Map(current)
          next.delete(id)
          return next
        })
      }, 220))
    }
    void app.setProductSoldOut(id, !wasSoldOut)
  }
  function renderProduct(product: Product) {
    const isSoldOut = soldOutIds.has(product.id)
    return <MenuProduct key={product.id} app={app} product={product} soldOut={isSoldOut} exiting={exiting.has(product.id)}
      toggleAvailability={() => toggleAvailability(product.id, isSoldOut)} open={() => setProductDetailId(product.id)}/>
  }

  return <>
    <div className="page-head">
      <div><p className="eyebrow">Lo que preparamos</p><h1>Menú</h1></div>
      {canMenu(app.role) && <button className="btn btn-primary" onClick={() => setEditing(blank)}><Plus size={18}/>Agregar</button>}
    </div>

    <label className="search menu-search">
      <Search size={18} aria-hidden="true"/>
      <input aria-label="Buscar producto" placeholder="Buscar en el menú" value={search} onChange={event => setSearch(event.target.value)}/>
    </label>

    {!products.length
      ? <Empty title={search ? 'No encontramos ese producto' : 'Tu menú está vacío'} action={!search && canMenu(app.role) ? <button className="btn btn-primary" onClick={() => setEditing(blank)}><Plus size={18}/>Agregar producto</button> : undefined}>
          {search ? 'Prueba con otro nombre.' : 'Agrega los productos y sus precios.'}
        </Empty>
      : <>
          {canMenu(app.role) && menuProducts.some(product => product.active) && <p className="menu-swipe-instruction"><ArrowDownLeft size={15} aria-hidden="true"/>Desliza hacia la izquierda para agotar.</p>}
          {menuProducts.length > 0 && <ul className="menu-list">{menuProducts.map(renderProduct)}</ul>}
          {soldOut.length > 0 && <section className="menu-sold-out" aria-labelledby="menu-sold-out-heading">
            <h2 id="menu-sold-out-heading">Agotados por hoy</h2>
            {canMenu(app.role) && <p className="menu-swipe-instruction"><ArrowDownLeft size={15} aria-hidden="true"/>Desliza hacia la izquierda para habilitar.</p>}
            <ul className="menu-list">{soldOut.map(renderProduct)}</ul>
          </section>}
        </>}

    {productDetail && !editing && !deleting && <Modal title="Detalle del producto" close={() => setProductDetailId(null)}>
      <div className="form-stack">
        <div className="menu-product-detail">
          <ProductPhoto app={app} product={productDetail}/>
          <div><strong>{productDetail.name}</strong><span>{productDetail.is_drink ? 'Agua o cola' : 'Comida'} · {productDetail.sold_out_on === day ? 'Agotado por hoy' : productDetail.active ? 'Disponible' : 'Oculto'}</span></div>
        </div>
        <div className="detail-total"><span>Precio</span><strong>{money(productDetail.price)}</strong></div>
        {!!productDetail.takeaway_fee && <div className="detail-total"><span>Recargo para llevar</span><strong>{money(productDetail.takeaway_fee)}</strong></div>}
        {canMenu(app.role) && <>
          {productDetail.active && productDetail.sold_out_on === day && <button type="button" className="btn btn-primary btn-block"
            disabled={app.productAvailabilityPending(productDetail.id)} onClick={() => void app.setProductSoldOut(productDetail.id, false)}>Habilitar hoy</button>}
          <div className="menu-product-detail-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setEditing(productDetail)}><Pencil size={17}/>Editar</button>
            <button type="button" className="btn btn-danger-ghost" onClick={() => setDeleting(productDetail)}><Trash2 size={17}/>Eliminar</button>
          </div>
        </>}
      </div>
    </Modal>}
    {editing && <ProductForm key={editing.id} app={app} product={editing} close={() => setEditing(null)}/>}

    {deleting && <Modal title="Eliminar producto" close={() => setDeleting(null)}>
      <div className="form-stack">
        <div className="alert alert-danger">
          <Trash2 size={20}/>
          <div><strong>{deleting.name}</strong><p>Dejará de aparecer en el menú. Los pedidos anteriores conservan su nombre y precio.</p></div>
        </div>
        {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
        <button className="btn btn-danger btn-block btn-lg" disabled={app.busy} onClick={async () => { if (await app.deleteProduct(deleting)) { setDeleting(null); setProductDetailId(null) } }}>
          <Trash2 size={18}/>{app.busy ? 'Eliminando…' : 'Sí, eliminar producto'}
        </button>
        <button className="btn btn-ghost btn-block" disabled={app.busy} onClick={() => setDeleting(null)}>Volver</button>
      </div>
    </Modal>}
  </>
}

function ProductForm({ app, product, close }: { app: Restaurant; product: Product; close: () => void }) {
  const [hasFee, setHasFee] = useState((product.takeaway_fee || 0) > 0)
  const [fee, setFee] = useState(product.takeaway_fee ? String(product.takeaway_fee / 100) : '')
  const [uploading, setUploading] = useState(false)
  const [draft, setDraft] = useState({ ...product, prep_minutes: product.prep_minutes || 10 })
  const [price, setPrice] = useState(product.price ? String(product.price / 100) : '')

  function applyFee() {
    setHasFee(true)
    if (!fee.trim()) setFee('0.25')
  }

  return <Modal title={product.id ? 'Editar producto' : 'Nuevo producto'} close={close} page>
    <form className="form-stack" onSubmit={async event => {
      event.preventDefault()
      if (await app.saveProduct({
        ...draft,
        price: cents(price),
        takeaway_fee: hasFee ? cents(fee) : 0,
        business: draft.is_drink ? 'carreta' : 'palatto',
        category: draft.is_drink ? 'Aguas y colas' : 'General',
      })) close()
    }}>
      <label className="photo-field">Foto
        <ProductPhoto app={app} product={draft}/>
        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={uploading} onChange={async event => {
          const file = event.target.files?.[0]
          if (!file) return
          setUploading(true)
          try { const path = await app.uploadProductPhoto(file); setDraft(current => ({ ...current, image_path: path })) }
          catch (error) { app.setError(error instanceof Error ? error.message : 'No se pudo subir la foto.') }
          finally { setUploading(false) }
        }}/>
        {uploading && <span className="tiny">Subiendo la foto…</span>}
      </label>
      <label>Nombre<input required maxLength={120} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} placeholder="Ej. Hamburguesa Palatto"/></label>
      <label>Precio ($)<input type="number" inputMode="decimal" step="0.01" min="0.01" max="10000" required value={price} onChange={event => setPrice(event.target.value)}/></label>
      <label className="switch-row">
        <span><strong>Es agua o cola</strong><small>Se suma aparte en el resumen del día.</small></span>
        <input type="checkbox" checked={Boolean(draft.is_drink)} onChange={event => setDraft({ ...draft, is_drink: event.target.checked })}/>
      </label>
      <fieldset className="fieldset">
        <legend>Tarifa para llevar</legend>
        <div className="segmented">
          <button type="button" className={!hasFee ? 'active' : ''} aria-pressed={!hasFee} onClick={() => setHasFee(false)}>No aplica</button>
          <button type="button" className={hasFee ? 'active' : ''} aria-pressed={hasFee} onClick={applyFee}>Sí aplica</button>
        </div>
        {hasFee && <label>Adicional por unidad ($)<input type="number" inputMode="decimal" min="0.01" max="10000" step="0.01" required value={fee} onChange={event => setFee(event.target.value)} placeholder="0.25"/></label>}
      </fieldset>
      <label className="switch-row">
        <span><strong>Disponible en el menú</strong><small>Si lo ocultas, no se puede pedir.</small></span>
        <input type="checkbox" checked={draft.active} onChange={event => setDraft({ ...draft, active: event.target.checked })}/>
      </label>
      {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
      <button className="btn btn-primary btn-lg btn-block" disabled={app.busy || uploading}>{product.id ? 'Guardar cambios' : 'Crear producto'}<Check size={18}/></button>
    </form>
  </Modal>
}

/* ---------------------------------------------------------------- Equipo */

function Team({ app }: { app: Restaurant }) {
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState(() => temporaryPassword())
  const [role, setRole] = useState<Role>('mesera')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'activos' | 'todos' | 'inactivos'>('activos')
  const [copied, setCopied] = useState(false)
  const [emails, setEmails] = useState<Record<string, string>>({})
  const [selected, setSelected] = useState<Profile | null>(null)
  const [credential, setCredential] = useState<{ id: string; email: string; password: string } | null>(null)
  const [credentialCopied, setCredentialCopied] = useState(false)
  const [teamError, setTeamError] = useState('')
  const people = app.data.profiles.filter(person =>
    (filter === 'todos' || (filter === 'activos' ? person.active : !person.active)) && person.name.toLowerCase().includes(search.trim().toLowerCase()))
  const activeCount = app.data.profiles.filter(person => person.active).length

  useEffect(() => {
    let alive = true
    void app.getManagedUsers().then(users => {
      if (alive) setEmails(Object.fromEntries(users.map(user => [user.id, user.email])))
    }).catch(error => { if (alive) setTeamError(error instanceof Error ? error.message : 'No se pudieron cargar los correos.') })
    return () => { alive = false }
  }, [app.profile?.id])

  return <>
    <div className="page-head team-page-head">
      <div><p className="eyebrow">Accesos de Palatto</p><h1>Equipo</h1><p className="muted">{displayNumber(activeCount)} cuentas activas · {displayNumber(app.data.profiles.length - activeCount)} desactivadas</p></div>
      <button className="btn btn-primary" onClick={() => { setPassword(temporaryPassword()); setAdding(true); setCopied(false) }}><Plus size={18}/>Crear cuenta</button>
    </div>

    <section className="team-tools" aria-label="Buscar y filtrar cuentas">
      <label className="search"><Search size={18}/><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar por nombre" aria-label="Buscar por nombre"/></label>
      <div className="segmented" role="group" aria-label="Estado de las cuentas">
        {([['activos', 'Activas'], ['todos', 'Todas'], ['inactivos', 'Desactivadas']] as const).map(([key, label]) => <button type="button" key={key} className={filter === key ? 'active' : ''} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>)}
      </div>
    </section>

    <ul className="team-list team-cards">
      {people.map(person => <li className={`team-row ${person.active ? '' : 'inactive'}`} key={person.id}>
        <button className="team-person" onClick={() => { setSelected(person); setCredential(null); setTeamError('') }} aria-label={`Ver cuenta de ${person.name}`}><span className="avatar avatar-lg">{person.name.slice(0, 1)}</span><div className="team-info"><strong>{person.name}</strong><small>{person.active ? 'Cuenta activa' : 'Acceso pausado'}{person.id === app.profile?.id ? ' · Tú' : ''}</small><span className="team-email-preview">{emails[person.id] || 'Ver datos de acceso'}</span></div><ArrowRight size={17}/></button>
        <label className="team-role-label" htmlFor={`role-${person.id}`}>Rol</label>
        <select id={`role-${person.id}`} value={person.role} disabled={app.busy || person.id === app.profile?.id}
          onChange={event => void app.manageUser({ id: person.id, name: person.name, role: event.target.value as Role, active: person.active })}>
          {roles.map(item => <option key={item} value={item}>{labels[item]}</option>)}
        </select>
        {person.id !== app.profile?.id && <button className={`team-access ${person.active ? '' : 'paused'}`} disabled={app.busy}
          onClick={() => void app.manageUser({ id: person.id, name: person.name, role: person.role, active: !person.active })}><Power size={16}/>{person.active ? 'Desactivar' : 'Activar'}</button>}
      </li>)}
      {!people.length && <li className="team-empty">No hay cuentas que coincidan con esta búsqueda.</li>}
    </ul>

    <details className="roles-guide">
      <summary>¿Qué puede hacer cada rol?</summary>
      {[['Superadmin', 'Acceso total y gestión de usuarios.'], ['Administrador', 'Pedidos, menú y caja de Palatto.'], ['Cocinero', 'Toma y cobra pedidos de cocina.'], ['Mesera', 'Toma, modifica y cobra pedidos.'], ['Mesero', 'Toma, modifica y cobra pedidos.'], ['Visualizador', 'Solo consulta, sin cambios.']].map(([title, description]) =>
        <div key={title}><strong>{title}</strong><p>{description}</p></div>)}
    </details>

    {adding && <Modal title="Agregar al equipo" close={() => setAdding(false)} page>
      <form className="form-stack" onSubmit={async event => {
        event.preventDefault()
        if (await app.manageUser({ name, email, password, role })) { setName(''); setEmail(''); setPassword(temporaryPassword()); setAdding(false) }
      }}>
        <label>Nombre<input required maxLength={100} value={name} onChange={event => setName(event.target.value)} placeholder="Ej. Ana Torres"/></label>
        <label>Correo<input type="email" inputMode="email" required value={email} onChange={event => setEmail(event.target.value)} placeholder="ana@correo.com"/></label>
        <div className="temporary-password"><label>Contraseña temporal<input type="text" autoComplete="off" required minLength={10} value={password} onChange={event => setPassword(event.target.value)} spellCheck={false}/></label>
          <div className="temporary-actions"><button type="button" className="btn btn-ghost" onClick={() => { setPassword(temporaryPassword()); setCopied(false) }}><History size={17}/>Generar otra</button>
            <button type="button" className="btn btn-ghost" onClick={() => { void navigator.clipboard.writeText(password); setCopied(true) }}><ClipboardList size={17}/>{copied ? 'Copiada' : 'Copiar'}</button></div>
          <small>Compártela directamente con la persona. Se le pedirá cambiarla al ingresar.</small>
        </div>
        <label>Rol<select value={role} onChange={event => setRole(event.target.value as Role)}>{roles.map(item => <option key={item} value={item}>{labels[item]}</option>)}</select></label>
        {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
        <button className="btn btn-primary btn-lg btn-block" disabled={app.busy}><Plus size={18}/>Crear usuario</button>
      </form>
    </Modal>}

    {selected && <Modal title="Datos de acceso" close={() => setSelected(null)} page>
      <div className="team-account-details">
        <div className="team-account-identity"><span className="avatar avatar-lg">{selected.name.slice(0, 1)}</span><div><strong>{selected.name}</strong><small>{labels[selected.role]}</small></div></div>
        <div className="credential-field"><small>Correo de ingreso</small><strong>{emails[selected.id] || 'Cargando correo…'}</strong></div>
        <div className="credential-field"><small>Contraseña</small>{credential?.id === selected.id
          ? <><code>{credential.password}</code><button type="button" className="btn btn-ghost btn-sm" onClick={() => { void navigator.clipboard.writeText(credential.password).then(() => setCredentialCopied(true)) }}><ClipboardList size={16}/>{credentialCopied ? 'Copiada' : 'Copiar contraseña'}</button></>
          : <p>La contraseña actual está protegida y no se puede recuperar. Puedes generar una nueva contraseña temporal.</p>}</div>
        {teamError && <p className="alert alert-error" role="alert">{teamError}</p>}
        <button className="btn btn-primary btn-lg btn-block" disabled={app.busy} onClick={async () => {
          const result = await app.resetUserPassword(selected.id)
          if (result) { setCredential({ id: selected.id, email: result.email, password: result.temporaryPassword }); setEmails(current => ({ ...current, [selected.id]: result.email })); setCredentialCopied(false) }
        }}><KeyRound size={18}/>Generar contraseña temporal</button>
        <p className="tiny">Al iniciar sesión, la persona deberá cambiar la contraseña temporal.</p>
      </div>
    </Modal>}
  </>
}

function temporaryPassword() {
  return `Pala-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}!`
}

function PasswordChange({ app, mandatory = false }: { app: Restaurant; mandatory?: boolean }) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [show, setShow] = useState(false)
  const [message, setMessage] = useState('')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setMessage('')
    if (password.length < 10) { setMessage('Usa al menos 10 caracteres.'); return }
    if (password !== confirm) { setMessage('Las contraseñas no coinciden.'); return }
    await app.changePassword(password)
  }
  const form = <form className="form-stack" onSubmit={event => void submit(event)}>
      <label>Nueva contraseña<input type={show ? 'text' : 'password'} autoComplete="new-password" minLength={10} value={password} onChange={event => setPassword(event.target.value)} required/></label>
      <label>Repite la contraseña<input type={show ? 'text' : 'password'} autoComplete="new-password" minLength={10} value={confirm} onChange={event => setConfirm(event.target.value)} required/></label>
      <label className="check-row"><input type="checkbox" checked={show} onChange={event => setShow(event.target.checked)}/>Mostrar contraseñas</label>
      {(message || app.error) && <p className="alert alert-error" role="alert">{message || app.error}</p>}
      <button className="btn btn-primary btn-lg btn-block" disabled={app.busy}>{app.busy ? 'Guardando…' : 'Guardar contraseña'}<Check size={18}/></button>
    </form>
  if (!mandatory) return <div className="password-inline"><div className="signin-heading"><h2>Cambiar contraseña</h2><p>Usa una contraseña que no compartas con otras cuentas.</p></div>{form}</div>
  return <main className="signin"><section className="signin-card password-card">
    <img className="signin-logo" src="/palatto-logo.png" alt="Palatto"/>
    <div className="signin-heading"><h1>Crea tu contraseña</h1><p>Tu contraseña temporal es de un solo uso. Elige una personal para continuar.</p></div>
    {form}
  </section></main>
}

function notificationIcon(event: string) {
  if (event === 'cash_movement' || event === 'cash_transfer') return <Banknote size={18}/>
  if (event.startsWith('order') || event === 'split_payment') return <ClipboardList size={18}/>
  if (event.startsWith('supply')) return <PackageOpen size={18}/>
  if (event.startsWith('product')) return <BookOpen size={18}/>
  if (event.startsWith('user') || event.startsWith('password')) return <Users size={18}/>
  return <Bell size={18}/>
}

function Notifications({ app, back, onOrder }: { app: Restaurant; back: () => void; onOrder: (id: string) => void }) {
  const preferences = readNotificationPreferences(app.profile!.id)
  const items = app.data.notifications.filter(item => {
    return preferences[item.event] !== false
  })
  return <div className="notifications-page">
    <div className="subpage-bar">
      <button className="back-button" onClick={back} aria-label="Volver"><ChevronLeft size={22}/><span>Volver</span></button>
      <div><p className="eyebrow">Actividad de Palatto</p><h1>Notificaciones</h1></div>
    </div>
    {!items.length
      ? <Empty title="Sin notificaciones">Aquí verás los pedidos, cobros, movimientos de caja, menú e insumos a medida que ocurran.</Empty>
      : <ul className="notification-list">
          {items.map(item => {
            const order = item.order_id ? app.data.orders.find(order => order.id === item.order_id) : undefined
            return <li className={`notification-card ${item.event === 'cash_movement' ? 'is-cash' : ''}`} key={item.id}>
              <span className="notification-icon">{notificationIcon(item.event)}</span>
              <div className="notification-copy">
                <strong>{item.title}</strong>
                <p>{item.body}</p>
                <small>{item.actor_name ? `${item.actor_name} · ` : ''}{dateTime(item.created_at)}</small>
                {order && <button type="button" className="link-button" onClick={() => onOrder(order.id)}>Ver pedido #{number(order.number)}<ArrowRight size={15}/></button>}
              </div>
            </li>
          })}
        </ul>}
  </div>
}

function ProfilePhotoCropper({ app, file, close, onSaved }: { app: Restaurant; file: File; close: () => void; onSaved: () => void }) {
  const [source, setSource] = useState('')
  const [x, setX] = useState(50)
  const [y, setY] = useState(50)
  const [zoom, setZoom] = useState(1)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const url = URL.createObjectURL(file)
    setSource(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  useEffect(() => {
    if (!source) return
    const image = new Image()
    image.onload = () => {
      const canvas = canvasRef.current
      const context = canvas?.getContext('2d')
      if (!canvas || !context) return
      const size = canvas.width
      const scale = Math.max(size / image.naturalWidth, size / image.naturalHeight) * zoom
      const width = image.naturalWidth * scale
      const height = image.naturalHeight * scale
      context.clearRect(0, 0, size, size)
      context.drawImage(image, (size - width) * x / 100, (size - height) * y / 100, width, height)
    }
    image.src = source
  }, [source, x, y, zoom])
  async function saveCrop() {
    const canvas = canvasRef.current
    if (!canvas) return
    setSaving(true); setError('')
    try {
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error('No se pudo recortar la foto.')), 'image/jpeg', .9))
      await app.saveProfilePhoto(new File([blob], 'foto-perfil.jpg', { type: 'image/jpeg' }))
      onSaved()
      close()
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'No se pudo guardar la foto.') }
    finally { setSaving(false) }
  }
  return <Modal title="Ajustar foto de perfil" close={close} page>
    <div className="profile-cropper">
      <p>Desliza los controles hasta que tu cara quede centrada en el círculo.</p>
      <div className="profile-crop-stage"><canvas ref={canvasRef} width={512} height={512} aria-label="Vista previa circular del encuadre"/></div>
      <label>Acercamiento<input type="range" min="1" max="3" step="0.01" value={zoom} onChange={event => setZoom(Number(event.target.value))}/></label>
      <label>Encuadre horizontal<input type="range" min="0" max="100" step="1" value={x} onChange={event => setX(Number(event.target.value))}/></label>
      <label>Encuadre vertical<input type="range" min="0" max="100" step="1" value={y} onChange={event => setY(Number(event.target.value))}/></label>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <button className="btn btn-primary btn-lg btn-block" disabled={saving || !source} onClick={() => void saveCrop()}>{saving ? 'Guardando foto…' : 'Guardar encuadre'}<Check size={18}/></button>
    </div>
  </Modal>
}


function AccountPage({ app, installPrompt, installed, navigate, appearance, onAppearanceChange, onInstall }: { app: Restaurant; installPrompt: Event | null; installed: boolean; navigate: (page: Page) => void; appearance: { theme: string; accent: string }; onAppearanceChange: (key: 'theme' | 'accent', value: string) => void; onInstall: () => void }) {
  const [section, setSection] = useState<'inicio' | 'seguridad' | 'notificaciones' | 'instalar' | 'personalizacion' | 'version'>('inicio')
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [nameEditing, setNameEditing] = useState(false)
  const [profileName, setProfileName] = useState(app.profile!.name)
  const [nameMessage, setNameMessage] = useState('')
  const [photoMessage, setPhotoMessage] = useState('')
  const [photoFile, setPhotoFile] = useState<File | null>(null)
  const [pushBusy, setPushBusy] = useState(false)
  const [pushMessage, setPushMessage] = useState('')
  const [pushEnabled, setPushEnabled] = useState(false)
  const [notificationPreferences, setNotificationPreferences] = useState<NotificationPreferences>(() => readNotificationPreferences(app.profile!.id))
  const [preferencesBusy, setPreferencesBusy] = useState(false)
  const vapidPublicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined
  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return
    const refreshSubscriptionState = () => {
      void navigator.serviceWorker.ready.then(async registration => {
        const subscription = await registration.pushManager.getSubscription()
        setPushEnabled(Boolean(subscription))
        if (!subscription) return
        const status = await app.push({ action: 'subscription_status', endpoint: subscription.endpoint }) as { registered?: boolean; preferences?: NotificationPreferences }
        if (status.registered && status.preferences) {
          setNotificationPreferences(normalizePreferences(status.preferences))
          localStorage.setItem(notificationPreferenceKey(app.profile!.id), JSON.stringify(status.preferences))
        }
      }).catch(() => undefined)
    }
    refreshSubscriptionState()
    window.addEventListener('palatto:push-subscription-synced', refreshSubscriptionState)
    return () => window.removeEventListener('palatto:push-subscription-synced', refreshSubscriptionState)
  }, [app.profile!.id])
  async function updateNotificationPreference(key: string, enabled: boolean) {
    const next = { ...notificationPreferences, [key]: enabled }
    setNotificationPreferences(next)
    localStorage.setItem(notificationPreferenceKey(app.profile!.id), JSON.stringify(next))
    if (!pushEnabled) return
    setPreferencesBusy(true); setPushMessage('')
    try {
      const registration = await navigator.serviceWorker.ready
      const subscription = await registration.pushManager.getSubscription()
      if (!subscription) { setPushEnabled(false); return }
      await app.push({ action: 'update_preferences', endpoint: subscription.endpoint, preferences: next })
      setPushMessage('Preferencias guardadas en este dispositivo.')
    } catch (error) { setPushMessage(error instanceof Error ? error.message : 'No se pudieron guardar las preferencias.') }
    finally { setPreferencesBusy(false) }
  }
  async function togglePush() {
    setPushBusy(true); setPushMessage('')
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) throw new Error('Este navegador no admite notificaciones push.')
      const registration = await navigator.serviceWorker.ready
      const current = await registration.pushManager.getSubscription()
      if (current) {
        await app.push({ action: 'unsubscribe', endpoint: current.endpoint })
        await current.unsubscribe()
        localStorage.setItem(pushDisabledKey(app.profile!.id), '1')
        setPushEnabled(false); setPushMessage('Notificaciones desactivadas en este dispositivo.')
      } else {
        if (!vapidPublicKey) throw new Error('Falta añadir VITE_VAPID_PUBLIC_KEY en Vercel para habilitar las notificaciones.')
        const permission = await Notification.requestPermission()
        if (permission !== 'granted') throw new Error('Permite las notificaciones para poder activarlas.')
        const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeVapidKey(vapidPublicKey) })
        await app.push({ action: 'subscribe', subscription: subscription.toJSON(), preferences: notificationPreferences })
        localStorage.removeItem(pushDisabledKey(app.profile!.id))
        setPushEnabled(true); setPushMessage('Este dispositivo recibirá avisos de cambios importantes en Palatto.')
      }
    } catch (error) { setPushMessage(error instanceof Error ? error.message : 'No se pudieron actualizar las notificaciones.') }
    finally { setPushBusy(false) }
  }
  const sectionTitles = { seguridad: 'Seguridad', notificaciones: 'Notificaciones', instalar: 'Instalar Palatto', personalizacion: 'Personalización', version: 'Detalles de la última actualización' } as const
  const settingItems = [
    { id: 'seguridad' as const, title: 'Seguridad', description: 'Contraseña y acceso a tu cuenta', icon: ShieldCheck, tone: 'green' },
    { id: 'notificaciones' as const, title: 'Notificaciones', description: pushEnabled ? 'Avisos activados en este dispositivo' : 'Configura los avisos de Palatto', icon: Bell, tone: 'orange' },
    { id: 'instalar' as const, title: 'Instalar aplicación', description: installed ? 'Palatto está instalada' : 'Acceso directo desde tu pantalla de inicio', icon: Download, tone: 'blue' },
    { id: 'personalizacion' as const, title: 'Personalización', description: 'Tema y color de la aplicación', icon: Pencil, tone: 'purple' },
    { id: 'version' as const, title: 'Detalles de la versión', description: 'Novedades, correcciones y optimizaciones', icon: ClipboardList, tone: 'blue' },
  ]
  return <div className="settings-page profile-page">
    <div className="page-head settings-heading">{section !== 'inicio' && <button className="btn btn-ghost btn-sm settings-back" type="button" onClick={() => setSection('inicio')}><ChevronLeft size={18}/>Ajustes</button>}<div><h1>{section === 'inicio' ? 'Ajustes' : sectionTitles[section]}</h1>{section === 'inicio' && <p>Tu cuenta y preferencias de Palatto</p>}</div></div>
    {section === 'inicio' && <>
    <section className="account-profile-card">
      <div className="profile-identity">
        <label className="profile-avatar-pick" aria-label="Elegir foto de perfil">
          <span className="avatar avatar-lg">{app.profile!.avatar_path ? <img src={app.profilePhotoUrl(app.profile!.avatar_path)} alt="Foto de perfil"/> : app.profile!.name.slice(0, 1)}</span>
          <input type="file" accept="image/jpeg,image/png,image/webp" onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) { setPhotoMessage(''); setPhotoFile(file) } }}/>
        </label>
        <div className="profile-identity-copy"><strong>{app.profile!.name}</strong><span className="profile-role-label">{labels[app.role]}</span></div>
      </div>
      {!nameEditing && <button className="profile-edit-name" type="button" aria-label="Cambiar nombre" title="Cambiar nombre" onClick={() => { setProfileName(app.profile!.name); setNameMessage(''); setNameEditing(true) }}><Pencil size={16}/></button>}
    </section>
    {nameEditing && <form className="profile-name-form" onSubmit={async event => { event.preventDefault(); setNameMessage(''); if (await app.updateProfileName(profileName)) { setNameMessage('Nombre actualizado.'); setNameEditing(false) } }}>
          <label>Nombre<input value={profileName} onChange={event => setProfileName(event.target.value)} minLength={2} maxLength={60} required autoFocus/></label>
          {app.error && <p className="alert alert-error" role="alert">{app.error}</p>}
          <div className="profile-name-actions"><button className="btn btn-primary" disabled={app.busy || profileName.trim() === app.profile!.name}>{app.busy ? 'Guardando…' : 'Guardar cambios'}</button><button className="btn btn-ghost" type="button" disabled={app.busy} onClick={() => setNameEditing(false)}>Cancelar</button></div>
        </form>}
    {nameMessage && <p className="tiny" role="status">{nameMessage}</p>}
    {photoMessage && <p className="tiny" role="status">{photoMessage}</p>}
    {photoFile && <ProfilePhotoCropper app={app} file={photoFile} close={() => setPhotoFile(null)} onSaved={() => setPhotoMessage('Foto de perfil actualizada.')}/>}
    <nav className="settings-menu" aria-label="Opciones de ajustes">{settingItems.map(item => <button className="settings-menu-item" key={item.id} type="button" onClick={() => setSection(item.id)}><span className={`settings-menu-icon ${item.tone}`}><item.icon size={19}/></span><span className="settings-menu-copy"><strong>{item.title}</strong><small>{item.description}</small></span><ArrowRight size={18}/></button>)}</nav>
    <div className="account-links">
      <button className="account-link" onClick={() => navigate('insumos')}><PackageOpen size={20}/><span>Insumos y stock</span><ArrowRight size={18}/></button>
      {app.role === 'superadmin' && <button className="account-link" onClick={() => navigate('equipo')}><Users size={20}/><span>Equipo y cuentas</span><ArrowRight size={18}/></button>}
    </div>
    <button className="btn btn-ghost btn-block settings-logout" disabled={app.busy} onClick={() => void app.logout()}><LogOut size={18}/>Cerrar sesión</button>
    </>}
    {section === 'seguridad' && <section className="settings-card">
      <div className="settings-card-title"><ShieldCheck size={20}/><div><h2>Seguridad</h2><p>Actualiza tu clave cuando quieras.</p></div></div>
      <button className="account-link" onClick={() => setPasswordOpen(value => !value)}><span>{passwordOpen ? 'Cerrar cambio de contraseña' : 'Cambiar contraseña'}</span><ArrowRight size={18}/></button>
      {passwordOpen && <PasswordChange app={app}/>}
    </section>}
    {section === 'notificaciones' && <section className="settings-card">
      <div className="settings-card-title"><Bell size={20}/><div><h2>Notificaciones</h2><p>Elige qué avisos quieres recibir en este dispositivo.</p></div></div>
      <button className={`btn ${pushEnabled ? 'btn-ghost' : 'btn-primary'} btn-block`} disabled={pushBusy} onClick={() => void togglePush()}>{pushBusy ? 'Actualizando…' : pushEnabled ? 'Desactivar en este dispositivo' : 'Activar notificaciones'}<Bell size={17}/></button>
      <div className="notification-preferences">
        {([
          ['orders', 'Pedidos', 'Pedidos nuevos, cobros y entregas', ClipboardList],
          ['cash', 'Caja', 'Ingresos, gastos y retiros', WalletCards],
          ['menu', 'Menú', 'Cambios en productos y fotos', ShoppingBag],
          ['supplies', 'Insumos', 'Compras, pagos y movimientos', PackageOpen],
          ['account', 'Cuenta y equipo', 'Cambios de cuentas y seguridad', Users],
        ] as const).map(([key, title, description, Icon]) => <details key={key}>
          <summary className="notification-category-summary">
            <Icon size={20} aria-hidden="true"/>
            <span><strong>{title}</strong><small>{description}</small></span>
            <span className="notification-category-toggle" aria-hidden="true"><Plus size={19}/><Minus size={19}/></span>
          </summary>
          {Object.entries(notificationActions[key]).map(([action, label]) => <div key={action} className="notification-preference">
            <span><strong>{label}</strong></span>
            <button type="button" className={notificationPreferences[action] ? 'app-switch is-on' : 'app-switch'} role="switch" aria-checked={notificationPreferences[action]} aria-label={label} disabled={preferencesBusy} onClick={() => void updateNotificationPreference(action, !notificationPreferences[action])}><span/></button>
          </div>)}
        </details>)}
      </div>
      {pushMessage && <p className="tiny" role="status">{pushMessage}</p>}
      {typeof Notification !== 'undefined' && Notification.permission === 'denied' && <p className="tiny">El navegador bloqueó los avisos. Cámbialo en los permisos del sitio.</p>}
    </section>}
    {section === 'instalar' && <section className="settings-card">
      <div className="settings-card-title"><Download size={20}/><div><h2>Instalar Palatto</h2><p>Abre la app desde tu pantalla de inicio.</p></div></div>
      {installed ? <p className="install-state"><Check size={17}/>Palatto ya está instalada en este dispositivo.</p>
        : installPrompt ? <button className="btn btn-primary btn-block" onClick={onInstall}>Instalar aplicación<Download size={17}/></button>
        : <p className="install-help">En el menú del navegador, elige <strong>Instalar aplicación</strong> o <strong>Añadir a pantalla principal</strong>.</p>}
    </section>}
    {section === 'personalizacion' && <section className="settings-card appearance-card">
      <div className="settings-card-title"><Pencil size={20}/><div><h2>Personaliza Palatto</h2><p>Se guarda en este dispositivo y también se aplica en la app instalada.</p></div></div>
      <fieldset className="appearance-field"><legend>Tema</legend><div className="appearance-options">{[['system','Sistema'],['light','Claro'],['dark','Oscuro']].map(([value,label]) => <button key={value} type="button" className={`appearance-choice ${appearance.theme === value ? 'selected' : ''}`} aria-pressed={appearance.theme === value} onClick={() => onAppearanceChange('theme', value)}><span className={`theme-preview ${value}`} aria-hidden="true"><i/><i/><i/></span><strong>{label}</strong>{appearance.theme === value && <Check size={16}/>}</button>)}</div></fieldset>
      <fieldset className="appearance-field"><legend>Color de acento</legend><div className="accent-options">{[['copper','Cobre'],['green','Verde'],['blue','Azul'],['plum','Ciruela'],['rose','Rosa'],['teal','Turquesa'],['slate','Grafito'],['gold','Dorado']].map(([value,label]) => <button key={value} type="button" className={`accent-choice accent-${value} ${appearance.accent === value ? 'selected' : ''}`} aria-pressed={appearance.accent === value} onClick={() => onAppearanceChange('accent', value)}><i aria-hidden="true"/><span>{label}</span>{appearance.accent === value && <Check size={15}/>}</button>)}</div></fieldset>
    </section>}
    {section === 'version' && <ReleaseDetails/>}
  </div>
}

function ReleaseDetails() {
  const releasedOn = new Intl.DateTimeFormat('es-EC', { day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ })
    .format(new Date(__APP_RELEASE_DATE__))
  const groups = [
    { title: 'Novedades', icon: Sparkles, tone: 'blue', items: releaseNotes.features },
    { title: 'Correcciones', icon: Wrench, tone: 'orange', items: releaseNotes.fixes },
    { title: 'Optimizaciones', icon: Zap, tone: 'green', items: releaseNotes.optimizations },
  ]
  return <section className="release-details" aria-label="Cambios de la versión">
    <header className="release-identity">
      <img src="/palatto-logo-small.png" alt="" width="64" height="64"/>
      <div><h2>My Palatto</h2><p>Pedidos, caja e insumos</p></div>
    </header>
    <dl className="release-build">
      <div><dt>Versión instalada</dt><dd>{__APP_VERSION__}</dd></div>
      <div><dt>Publicada el</dt><dd><time dateTime={__APP_RELEASE_DATE__}>{releasedOn}</time></dd></div>
    </dl>
    {groups.filter(group => group.items.length > 0).map(({ title, icon: Icon, tone, items }) => <section className="release-group" key={title}>
      <h2><span className={`settings-menu-icon ${tone}`}><Icon size={17} aria-hidden="true"/></span>{title}</h2>
      <ul>{items.map(item => <li key={item}>{item}</li>)}</ul>
    </section>)}
  </section>
}

/* --------------------------------------------------------------- Piezas */

function ProductPhoto({ app, product }: { app: Restaurant; product: Product }) {
  return product.image_path
    ? <img className="product-photo" src={app.productPhotoUrl(product.image_path)} alt={product.name} loading="lazy" decoding="async"/>
    : <span className="product-photo photo-placeholder" aria-hidden="true">{product.is_drink ? <Coffee size={22}/> : <Flame size={22}/>}</span>
}
