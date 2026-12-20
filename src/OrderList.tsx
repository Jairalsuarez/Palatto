import { correctedOrderPayments, dayKey, historyGroup, historyGroupLabel, isOrderCharge, type HistoryGrouping } from './lib/analytics'
import { Fragment, useEffect, useState } from 'react'
import { Banknote, Bell, CheckCheck, ChevronRight, Download, Image as ImageIcon, PackageCheck, Timer, UserRound, Users } from 'lucide-react'
import { displayNumber, displayNumericText, itemIsDrink, money, orderFinalized, orderHasPickup, orderKitchenReady, orderRequiresPickupConfirmation, orderService, orderTotal } from './lib/domain'
import type { Audit, Method, Movement, Order, OrderPayment, Profile } from './lib/domain'
import { receiptName } from './lib/receipts'
import type { ReceiptPhoto } from './lib/receipts'
import { PaymentMethodTag } from './PaymentMethodTag'
import { WhatsAppIcon } from './WhatsAppIcon'

const number = (n: number) => displayNumber(n)
const time = (value: string) => displayNumericText(new Date(value).toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' }))

export function PrepClock({ order }: { order: Order }) {
  const end = Date.parse(order.ready_at ?? '')
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const current = Date.now()
    setNow(current)
    if (!Number.isFinite(end) || current >= end) return
    const timer = window.setInterval(() => {
      const tick = Date.now()
      setNow(tick)
      if (tick >= end) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [end])
  if (!Number.isFinite(end)) return null
  const start = Date.parse(order.reopened_at ?? order.created_at)
  const duration = Math.max(1, end - start)
  const remaining = end - (order.prep_paused_at ? Date.parse(order.prep_paused_at) : now)
  if (remaining <= 0 && !orderHasPickup(order)) return null
  const progress = Math.max(0, Math.min(1, remaining / duration))
  const seconds = Math.max(0, Math.ceil(remaining / 1000))
  const label = remaining > 0 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '00:00'
  return <span className={`prep-clock-group ${remaining <= 5 * 60_000 ? 'is-near' : ''} ${remaining <= 0 ? 'is-ready' : ''}`} role="img" aria-label={remaining > 0 ? `Quedan ${label} para que esté listo` : 'Tiempo estimado cumplido'}>
    <span className="prep-clock" aria-hidden="true"><svg className="prep-clock-ring" viewBox="0 0 40 40"><circle className="prep-clock-track" cx="20" cy="20" r="17"/><circle className="prep-clock-progress" cx="20" cy="20" r="17" style={{ strokeDashoffset: `${107 * (1 - progress)}` }}/></svg><Timer className="prep-clock-icon" size={15}/></span>
    <span className="prep-clock-reading"><b>{label}</b><small>{remaining > 0 ? 'restantes' : 'estimado cumplido'}</small></span>
  </span>
}

export function OrderList({
  orders,
  canPay,
  payments,
  movements = [],
  open,
  pay,
  openPhoto,
  downloadPhoto,
  profiles = [],
  audits = [],
  photoUrl,
  deliver,
  markReady,
  sharePickup,
  historyGrouping,
  pendingPickupOrders,
}: {
  orders: Order[]
  canPay: boolean
  payments: OrderPayment[]
  movements?: Movement[]
  open: (order: Order) => void
  pay: (order: Order) => void
  openPhoto?: (photo: ReceiptPhoto) => void
  downloadPhoto?: (path: string, filename: string) => void
  profiles?: Profile[]
  audits?: Audit[]
  photoUrl?: (path: string | null | undefined) => string
  deliver?: (order: Order) => void
  markReady?: (order: Order) => void
  pendingPickupOrders?: ReadonlySet<string>
  historyGrouping?: HistoryGrouping
  sharePickup?: (order: Order) => void
}) {
  const completed = orders.length > 0 && orders.every(order => order.paid)
  const latestEditByOrder = new Map<string, Audit>()
  for (const audit of audits) {
    if (!audit.reason.toLowerCase().includes('edit')) continue
    const previous = latestEditByOrder.get(audit.order_id)
    if (!previous || audit.created_at > previous.created_at) latestEditByOrder.set(audit.order_id, audit)
  }
  const dateKey = (order: Order) => historyGrouping && order.delivered_at ? historyGroup(dayKey(order.delivered_at), historyGrouping) : dayKey(order.paid_at || order.created_at)
  const dateLabel = (order: Order) => displayNumericText(new Date(order.paid_at || order.created_at).toLocaleDateString('es-EC', {
    timeZone: 'America/Guayaquil', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  }))

  const correctedPayments = correctedOrderPayments(movements)
  return <ul className="order-list" aria-label="Pedidos por orden de llegada">
    {orders.map((order, index) => {
      const separator = (completed || historyGrouping) && (index === 0 || dateKey(orders[index - 1]) !== dateKey(order))
      const summary = order.items.map(item => `${displayNumber(item.quantity)} × ${item.name}`).join(' · ')
      const payable = !order.paid && canPay
      const pickup = orderHasPickup(order)
      const pickupCode = order.security_code_enabled ? order.security_code : null
      const sharedOnWhatsApp = Boolean(order.pickup_whatsapp_shared_at)
      const openedFromWhatsApp = Boolean(order.pickup_whatsapp_opened_at)
      const confirmPickup = orderRequiresPickupConfirmation(order)
      const ready = orderKitchenReady(order)
      const showReady = ready && (!pickup || confirmPickup)
      const finalized = orderFinalized(order)
      const kitchenReady = ready || (!pickup && !order.items.some(item => !itemIsDrink(item)))
      const split = payments.filter(payment => payment.order_id === order.id)
      const splitPaid = split.reduce((sum, payment) => sum + payment.amount, 0)
      const orderValue = orderTotal(order)
      const remaining = Math.max(0, orderValue - splitPaid)
      const movementMethods = movements
        .filter(movement => movement.order_id === order.id && isOrderCharge(movement))
        .map(movement => movement.method)
      const corrected = correctedPayments.get(order.id)
      const methods = corrected
        ? (['efectivo', 'transferencia'] as const).filter(method => corrected[method] !== 0)
        : Array.from(new Set<Method>(order.paid
        ? (split.length
          ? split.map(payment => payment.method)
          : order.mixed_payment
            ? movementMethods
          : order.method
            ? [order.method]
            : movementMethods)
        : []))
      const receiptEntries: ReceiptPhoto[] = []
      if (order.receipt) {
        receiptEntries.push({
          path: order.receipt,
          title: `Pedido #${number(order.number)}`,
          subtitle: `${order.customer} · ${money(orderValue)}`,
          name: receiptName(order.receipt, `comprobante-pedido-${order.number}`),
        })
      }
      for (const payment of split) {
        if (!payment.receipt) continue
        receiptEntries.push({
          path: payment.receipt,
          title: `Pedido #${number(order.number)} · ${payment.label}`,
          subtitle: `${money(payment.amount)} · Transferencia`,
          name: receiptName(payment.receipt, `comprobante-pedido-${order.number}-${payment.label}`),
        })
      }
      const singlePhoto = receiptEntries.length === 1 ? receiptEntries[0] : null
      return <Fragment key={order.id}>
        {separator && <li className="order-date-separator"><span>{historyGrouping ? historyGroupLabel(dateKey(order), historyGrouping) : dateLabel(order)}</span></li>}
        <li className={`order-card ${order.paid ? 'paid' : ''}`}>
        <div className="order-card-body">
        <button type="button" className="order-card-main" onClick={() => open(order)} aria-label={`Ver pedido #${number(order.number)}`}>
          <span className="order-top">
            {receiptEntries.length > 0 && <ImageIcon size={14} className="order-photo-indicator" aria-label="Tiene foto"/>}
            <span className="order-number">#{number(order.number)}</span>
            <span className={`chip ${finalized || showReady ? 'chip-done' : 'chip-live'}`}>
              <i aria-hidden="true"/>{finalized ? pickup ? 'Entregado' : 'Cobrado' : showReady ? pickup ? 'Listo' : 'Por cobrar' : order.paid ? 'Pagado' : 'En proceso'}
            </span>
            {!order.delivered_at && (order.prep_paused_at || pendingPickupOrders?.has(order.id)) && <span className="order-pickup-request">
              <Bell size={13} aria-hidden="true"/>Solicitando cambios
            </span>}
            {!order.delivered_at && !kitchenReady && order.ready_at
              ? <span className="order-header-clock"><PrepClock order={order}/></span>
              : <ChevronRight size={18} className="order-chevron" aria-hidden="true"/>}
          </span>
          <span className="order-meta">
              {orderService(order)} · {time(order.created_at)}
          </span>
          {order.paid && (methods.length > 0 || receiptEntries.length > 0) && <span className="order-payment-line">
            {methods.map(method => <PaymentMethodTag key={method} method={method}/>)}
            {receiptEntries.length > 0 && <span className="order-photo-flag"><ImageIcon size={13} aria-hidden="true"/>{receiptEntries.length > 1 ? `${displayNumber(receiptEntries.length)} fotos` : 'Con foto'}</span>}
          </span>}
          <span className="order-items">{summary}</span>
          {(() => {
            const edit = latestEditByOrder.get(order.id)
            const actor = edit ? profiles.find(profile => profile.id === edit.actor) : profiles.find(profile => profile.id === order.created_by)
            return actor ? <span className="order-actor"><span className="actor-avatar">{actor.avatar_path && photoUrl ? <img src={photoUrl(actor.avatar_path)} alt=""/> : actor.name.slice(0,1)}</span>{edit ? `Actualizado por ${actor.name}` : `Creado por ${actor.name}`}</span> : null
          })()}
          {order.notes && <span className="order-note-line">{order.notes}</span>}
          {!!split.length && <span className="order-split-line"><Users size={14} aria-hidden="true"/>{displayNumber(split.length)} {split.length === 1 ? 'pago' : 'pagos'} · falta {money(remaining)}</span>}
        </button>
        {(pickupCode || sharedOnWhatsApp) && <div className="order-card-pickup">
          {pickupCode && <span className="pickup-code order-pickup-code"><b>Código</b><strong>{pickupCode}</strong></span>}
          <div className="order-card-pickup-icons">
            {sharePickup && pickup && !finalized
              ? <button type="button" className={sharedOnWhatsApp ? 'pickup-share-action is-shared' : 'pickup-share-action'} onClick={() => sharePickup(order)}
                  aria-label={sharedOnWhatsApp ? 'Volver a compartir por WhatsApp' : 'Compartir por WhatsApp'} title="Compartir por WhatsApp">
                  <WhatsAppIcon size={19} aria-hidden={true}/>
                </button>
              : sharedOnWhatsApp && <span className="pickup-share-action is-shared pickup-share-indicator" role="img" aria-label="Compartido por WhatsApp" title="Compartido por WhatsApp">
                  <WhatsAppIcon size={19} aria-hidden={true}/>
                </span>}
            {openedFromWhatsApp && <span className="pickup-open-indicator" role="img" aria-label="El cliente abrió el enlace" title="El cliente abrió el enlace">
              <UserRound size={16} aria-hidden="true"/>
            </span>}
          </div>
        </div>}
        </div>
        <div className="order-foot">
          <div className="order-foot-summary">
          <span className="order-total">{money(orderValue)}</span>
            {singlePhoto && openPhoto && <button type="button" className="order-photo-btn" onClick={() => openPhoto(singlePhoto)} aria-label={`Ver foto del pedido #${number(order.number)}`}>
              <ImageIcon size={14} aria-hidden="true"/><span>Foto</span>
            </button>}
            {singlePhoto && downloadPhoto && <button type="button" className="order-photo-btn is-icon" onClick={() => downloadPhoto(singlePhoto.path, singlePhoto.name)} aria-label={`Descargar foto del pedido #${number(order.number)}`} title="Descargar foto">
              <Download size={14} aria-hidden="true"/>
            </button>}
          </div>
          {!order.delivered_at && (canPay || markReady) && <div className="order-foot-actions">
            {!kitchenReady && confirmPickup && markReady && <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(order.prep_paused_at)} onClick={() => markReady(order)}><CheckCheck size={16}/>Listo</button>}
            {confirmPickup && !finalized && order.paid && ready && canPay && deliver && <button type="button" className="btn btn-primary btn-sm" title="Entregar pedido" onClick={() => deliver(order)}><PackageCheck size={16} aria-hidden={true}/>Entregar</button>}
            {payable && <button type="button" className="btn btn-money btn-sm order-pay-action" onClick={() => pay(order)}>
              <Banknote size={17} aria-hidden="true"/>Cobrar
            </button>}
          </div>}
        </div>
        </li>
      </Fragment>
    })}
  </ul>
}
