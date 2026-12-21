export type Role = 'superadmin' | 'administrador' | 'cocinero' | 'mesera' | 'mesero' | 'visualizador'
export type Business = 'palatto' | 'carreta'
export type Method = 'efectivo' | 'transferencia'
export type CashAccount = Method | 'ganancia'
export const cashAccountLabels: Record<CashAccount, string> = { efectivo: 'Efectivo', transferencia: 'Banco Pichincha', ganancia: 'Ganancia' }
export interface AccountTransfer {
  id: string
  actor?: string
  source_account: CashAccount
  target_account: CashAccount | 'retiro'
  amount: number
  created_at: string
}
export function gainBalance(transfers: AccountTransfer[]) {
  return transfers.reduce((balance, entry) => balance + (entry.target_account === 'ganancia' ? entry.amount : entry.source_account === 'ganancia' ? -entry.amount : 0), 0)
}
export type MovementKind = 'ingreso' | 'gasto' | 'retiro' | 'cobro' | 'correccion' | 'transferencia'
export interface Profile { id: string; name: string; role: Role; active: boolean; email?: string; avatar_path?: string | null; must_change_password?: boolean }
export interface Product { sold_out_on?: string | null; takeaway_fee?: number; prep_minutes?: number; image_path?: string | null; id: string; name: string; price: number; business: Business; category: string; active: boolean; is_drink?: boolean }
export interface Item { base_price?: number; takeaway_fee?: number; takeaway_quantity?: number; is_drink?: boolean; product_id: string; name: string; price: number; quantity: number; business: Business }
export interface Order { takeaway?: boolean; split_payment?: boolean; mixed_payment?: boolean; delivered_at?: string | null; security_code_enabled?: boolean; security_code?: string | null; security_code_shared_at?: string | null; pickup_whatsapp_shared_at?: string | null; pickup_whatsapp_opened_at?: string | null; order_day?: string; reopened_at?: string | null; paid_at?: string | null; accepted_at?: string | null; ready_at?: string | null; auto_ready_at?: string | null; prep_paused_at?: string | null; prep_minutes?: number | null; created_by?: string; adjustment?: number; adjustment_reason?: string | null; id: string; number: number; customer: string; notes: string; items: Item[]; status: 'en_proceso' | 'completado'; paid: boolean; method: Method | null; receipt: string | null; created_at: string; version: number }
export interface Shift { id: string; business: Business; opened_at: string; closed_at: string | null }
export interface Movement { id: string; business: Business; amount: number; method: Method; reason: string; kind: MovementKind; order_id: string | null; deleted_order_id?: string | null; receipt?: string | null; created_at: string; actor?: string; version?: number; transfer_id?: string | null }
export interface OrderPayment { id: string; order_id: string; label: string; items: Item[]; amount: number; method: Method; receipt: string | null; created_by: string; created_at: string }
export interface Audit { id: string; order_id: string; reason: string; created_at: string; actor: string }
export interface AppSetting { key: string; value: string; updated_at?: string }
export interface AppNotification { id: string; event: string; title: string; body: string; order_id: string | null; movement_id: string | null; actor: string | null; actor_name: string | null; created_at: string }
export interface Data { products: Product[]; orders: Order[]; shifts: Shift[]; movements: Movement[]; order_payments: OrderPayment[]; profiles: Profile[]; audits: Audit[]; settings: AppSetting[]; notifications: AppNotification[]; accountTransfers: AccountTransfer[] }
export const roles: Role[] = ['superadmin', 'administrador', 'cocinero', 'mesera', 'mesero', 'visualizador']
export const labels: Record<Role, string> = { superadmin: 'Superadmin', administrador: 'Administrador', cocinero: 'Cocinero', mesera: 'Mesera', mesero: 'Mesero', visualizador: 'Visualizador' }
let sensitiveValuesHidden = false
export const setSensitiveValuesHidden = (hidden: boolean) => { sensitiveValuesHidden = hidden }
export const displayNumber = (value: string | number) => sensitiveValuesHidden ? '•••' : String(value)
export const displayNumericText = (value: string) => sensitiveValuesHidden ? value.replace(/\d/g, '•') : value
export const money = (cents: number) => sensitiveValuesHidden ? '••••' : new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD' }).format(cents / 100)
export const cents = (value: string) => Math.round(Number(value) * 100)
export const itemTotal = (item: Item) => item.price * item.quantity + (item.takeaway_fee || 0) * (item.takeaway_quantity || 0)
export function takeawayConversionFee(previous: Item[], next: Item[]): number {
  const previousItems = new Map(previous.map(item => [item.product_id, item]))
  return next.reduce((amount, item) => {
    const before = previousItems.get(item.product_id)
    if (!before) return amount
    const oldTakeaway = before.takeaway_quantity ?? 0
    const newTakeaway = item.takeaway_quantity ?? 0
    const takeawayChange = newTakeaway - oldTakeaway
    const serveChange = (item.quantity - newTakeaway) - (before.quantity - oldTakeaway)
    if (takeawayChange * serveChange >= 0) return amount
    const converted = Math.sign(takeawayChange) * Math.min(Math.abs(takeawayChange), Math.abs(serveChange))
    return amount + converted * (item.takeaway_fee ?? 0)
  }, 0)
}
export const itemIsDrink = (item: Item) => Boolean(item.is_drink) || item.business === 'carreta'
export const total = (items: Item[], business?: Business) => items.filter(i => !business || i.business === business).reduce((sum, i) => sum + itemTotal(i), 0)
export const canWrite = (role: Role) => role !== 'visualizador'
export const canTakeOrders = (role: Role) => role === 'superadmin' || role === 'administrador' || role === 'mesera' || role === 'mesero' || role === 'cocinero'
export const canKitchen = (role: Role) => role === 'cocinero'
export const canMenu = (role: Role) => ['superadmin', 'administrador', 'cocinero'].includes(role)
export const canCash = (role: Role, _b: Business) => role === 'superadmin' || role === 'administrador' || role === 'cocinero'
export const canEdit = (role: Role, order: Order) => order.paid
  ? canCash(role, 'palatto') && (order.status === 'completado' || Boolean(order.delivered_at)
    || isReopenedOrderInProcess(order) || Boolean(order.ready_at && !order.prep_paused_at))
  : canTakeOrders(role)
export function validatePayment(amount: number, method: Method, received: number, receipt: string | null) {
  if (method === 'efectivo' && amount > 0 && (!Number.isSafeInteger(received) || received < amount)) throw new Error('El efectivo recibido no cubre el importe.')
  if (method === 'transferencia' && !receipt) throw new Error('Sube la foto del comprobante antes de confirmar.')
}
export function split(items: Item[]) { return { palatto: total(items, 'palatto'), carreta: total(items, 'carreta') } }
export function orderTotal(order: Order) { return Math.max(0, total(order.items) + (order.adjustment || 0)) }
export function splitTotal(items: Item[], amount: number) {
  const base = split(items)
  if (!items.some(item => item.business === 'palatto')) return { palatto: 0, carreta: amount }
  const carreta = Math.min(base.carreta, amount)
  return { palatto: amount - carreta, carreta }
}
export function orderSplit(order: Order) { return splitTotal(order.items, orderTotal(order)) }

export function orderHasPickup(order: Order): boolean {
  return Boolean(order.takeaway || order.items.some(item => (item.takeaway_quantity ?? 0) > 0))
}

export function orderKitchenReady(order: Order): boolean {
  return order.status === 'completado'
}

export function orderFinalized(order: Order): boolean {
  return Boolean(order.delivered_at || (order.paid && orderKitchenReady(order) && !orderHasPickup(order)))
}

export function isReopenedOrderInProcess(order: Order): boolean {
  return Boolean(order.reopened_at && order.status === 'en_proceso' && !order.delivered_at)
}

export function additionalKitchenItems(previous: Item[], next: Item[]): Item[] {
  const previousQuantities = new Map<string, number>()
  for (const item of previous) {
    previousQuantities.set(item.product_id, (previousQuantities.get(item.product_id) ?? 0) + item.quantity)
  }
  return preparationLines(next).flatMap(item => {
    const quantity = item.quantity - (previousQuantities.get(item.product_id) ?? 0)
    return quantity > 0 ? [{ ...item, quantity }] : []
  })
}

export function preparationWindowEnded(order: Order, now = Date.now()): boolean {
  return !order.prep_paused_at && Boolean(order.delivered_at || order.status === 'completado'
    || !order.ready_at || Date.parse(order.ready_at) <= now)
}

export function preparationTimerRunning(order: Order, now = Date.now()): boolean {
  return order.status === 'en_proceso' && !order.delivered_at && !order.prep_paused_at
    && Date.parse(order.ready_at ?? '') > now
}

export function orderService(order: Order): string {
  const quantity = order.items.reduce((sum, item) => sum + item.quantity, 0)
  const takeaway = order.items.reduce((sum, item) => sum + Math.min(item.quantity, item.takeaway_quantity || 0), 0)
  if (!takeaway) return 'Para servir'
  if (takeaway >= quantity) return 'Para llevar'
  return `${takeaway} de ${quantity} para llevar`
}

function preparationLines(items: Item[]): Item[] {
  const lines = new Map<string, Item>()
  for (const item of items) {
    if (itemIsDrink(item) || item.quantity <= 0) continue
    lines.set(item.product_id, { ...item, quantity: item.quantity + (lines.get(item.product_id)?.quantity ?? 0) })
  }
  return [...lines.values()]
}

export function learnPreparationTimes(orders: Order[], audits: Audit[]): Map<string, { median: number; samples: number }> {
  const readyTimes = new Map<string, string>()
  const edited = new Set<string>()
  for (const audit of audits) {
    if (audit.reason.startsWith('Pedido editado')) edited.add(audit.order_id)
    if (audit.reason !== 'Preparación finalizada') continue
    const previous = readyTimes.get(audit.order_id)
    if (!previous || audit.created_at > previous) readyTimes.set(audit.order_id, audit.created_at)
  }
  const samples = new Map<string, number[]>()
  const recent = [...orders].sort((a, b) => b.created_at.localeCompare(a.created_at))
  for (const order of recent) {
    const readyAt = readyTimes.get(order.id)
    // A delivery or an automatic completion does not measure kitchen work.
    if (!readyAt || !order.accepted_at || order.reopened_at || edited.has(order.id)) continue
    const lines = preparationLines(order.items)
    if (lines.length !== 1) continue
    const [item] = lines
    const minutes = (Date.parse(readyAt) - Date.parse(order.accepted_at)) / 60_000
    const base = minutes - (item.quantity - 1) * 3
    if (!Number.isFinite(base) || base < 3 || base > 90) continue
    const values = samples.get(item.product_id) ?? []
    if (values.length >= 15) continue
    values.push(base)
    samples.set(item.product_id, values)
  }
  return new Map([...samples].flatMap(([id, values]) => {
    if (values.length < 3) return []
    values.sort((a, b) => a - b)
    return [[id, { median: values[Math.floor(values.length / 2)], samples: values.length }]] as const
  }))
}

export function orderPrepWorkload(items: Item[], learned: ReadonlyMap<string, { median: number; samples: number }>, products: ReadonlyMap<string, Product>): number {
  const lines = preparationLines(items)
  if (!lines.length) return 0
  const batches = lines.map(item => {
    const wings = /\balitas?\b/i.test(item.name)
    const configured = products.get(item.product_id)?.prep_minutes ?? 10
    const standard = Math.max(wings ? 15 : 10, configured)
    const observed = learned.get(item.product_id)
    const baseline = observed
      ? (standard * 4 + observed.median * observed.samples) / (4 + observed.samples)
      : standard
    return baseline + 3 * (item.quantity - 1)
  })
  return Math.max(...batches) + 5 * (lines.length - 1)
}

export function estimatePreparation(order: Pick<Order, 'id' | 'items'>, orders: Order[], learned: ReadonlyMap<string, { median: number; samples: number }>, products: ReadonlyMap<string, Product>, capTotal = true) {
  const own = orderPrepWorkload(order.items, learned, products)
  if (!own) return { minutes: 0, prepMinutes: 0, queueMinutes: 0 }
  const now = Date.now()
  let queueEnd = now
  const active = orders.filter(candidate => !candidate.delivered_at && candidate.status === 'en_proceso' && candidate.id !== order.id && candidate.items.some(item => !itemIsDrink(item)))
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
  for (const candidate of active) {
    const estimate = candidate.ready_at ? Date.parse(candidate.ready_at) : NaN
    const readyAt = candidate.prep_paused_at ? estimate + Math.max(0, now - Date.parse(candidate.prep_paused_at)) : estimate
    if (readyAt > now) queueEnd = Math.max(queueEnd, readyAt)
  }
  const prepMinutes = Math.min(240, Math.round(own))
  const wait = Math.ceil((queueEnd - now) / 60_000)
  const queueMinutes = capTotal ? Math.min(240 - prepMinutes, wait) : wait
  return { minutes: prepMinutes + queueMinutes, prepMinutes, queueMinutes }
}
