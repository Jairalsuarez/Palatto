export type Role = 'superadmin' | 'administrador' | 'cocinero' | 'mesera' | 'mesero' | 'visualizador'
export type Business = 'palatto' | 'carreta'
export type Method = 'efectivo' | 'transferencia'
export type MovementKind = 'ingreso' | 'gasto' | 'retiro' | 'cobro' | 'correccion' | 'transferencia'
export interface Profile { id: string; name: string; role: Role; active: boolean; email?: string; avatar_path?: string | null; must_change_password?: boolean }
export interface Product { takeaway_fee?: number; prep_minutes?: number; image_path?: string | null; id: string; name: string; price: number; business: Business; category: string; active: boolean; is_drink?: boolean }
export interface Item { base_price?: number; takeaway_fee?: number; takeaway_quantity?: number; is_drink?: boolean; product_id: string; name: string; price: number; quantity: number; business: Business }
export interface Order { takeaway?: boolean; split_payment?: boolean; mixed_payment?: boolean; delivered_at?: string | null; security_code_enabled?: boolean; security_code?: string | null; security_code_shared_at?: string | null; order_day?: string; paid_at?: string | null; accepted_at?: string | null; ready_at?: string | null; prep_minutes?: number | null; created_by?: string; adjustment?: number; adjustment_reason?: string | null; id: string; number: number; customer: string; notes: string; items: Item[]; status: 'en_proceso' | 'completado'; paid: boolean; method: Method | null; receipt: string | null; created_at: string; version: number }
export interface Shift { id: string; business: Business; opened_at: string; closed_at: string | null }
export interface Movement { id: string; business: Business; amount: number; method: Method; reason: string; kind: MovementKind; order_id: string | null; receipt?: string | null; created_at: string; actor?: string }
export interface OrderPayment { id: string; order_id: string; label: string; items: Item[]; amount: number; method: Method; receipt: string | null; created_by: string; created_at: string }
export interface Audit { id: string; order_id: string; reason: string; created_at: string; actor: string }
export interface AppSetting { key: string; value: string; updated_at?: string }
export interface AppNotification { id: string; event: string; title: string; body: string; order_id: string | null; movement_id: string | null; actor: string | null; actor_name: string | null; created_at: string }
export interface Data { products: Product[]; orders: Order[]; shifts: Shift[]; movements: Movement[]; order_payments: OrderPayment[]; profiles: Profile[]; audits: Audit[]; settings: AppSetting[]; notifications: AppNotification[] }
export const roles: Role[] = ['superadmin', 'administrador', 'cocinero', 'mesera', 'mesero', 'visualizador']
export const labels: Record<Role, string> = { superadmin: 'Superadmin', administrador: 'Administrador', cocinero: 'Cocinero', mesera: 'Mesera', mesero: 'Mesero', visualizador: 'Visualizador' }
let sensitiveValuesHidden = false
export const setSensitiveValuesHidden = (hidden: boolean) => { sensitiveValuesHidden = hidden }
export const displayNumber = (value: string | number) => sensitiveValuesHidden ? '•••' : String(value)
export const displayNumericText = (value: string) => sensitiveValuesHidden ? value.replace(/\d/g, '•') : value
export const money = (cents: number) => sensitiveValuesHidden ? '••••' : new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD' }).format(cents / 100)
export const cents = (value: string) => Math.round(Number(value) * 100)
export const itemTotal = (item: Item) => item.price * item.quantity + (item.takeaway_fee || 0) * (item.takeaway_quantity || 0)
export const itemIsDrink = (item: Item) => Boolean(item.is_drink) || item.business === 'carreta'
export const total = (items: Item[], business?: Business) => items.filter(i => !business || i.business === business).reduce((sum, i) => sum + itemTotal(i), 0)
export const canWrite = (role: Role) => role !== 'visualizador'
export const canTakeOrders = (role: Role) => role === 'superadmin' || role === 'administrador' || role === 'mesera' || role === 'mesero' || role === 'cocinero'
export const canKitchen = (role: Role) => role === 'cocinero'
export const canMenu = (role: Role) => ['superadmin', 'administrador'].includes(role)
export const canCash = (role: Role, _b: Business) => role === 'superadmin' || role === 'administrador' || role === 'cocinero'
export const canEdit = (role: Role, order: Order) => role !== 'visualizador' && !order.paid
export function validatePayment(amount: number, method: Method, received: number, receipt: string | null) {
  if (method === 'efectivo' && amount > 0 && (!Number.isSafeInteger(received) || received < amount)) throw new Error('El efectivo recibido no cubre el importe.')
  if (method === 'transferencia' && !receipt) throw new Error('Sube la foto del comprobante antes de confirmar.')
}
export function split(items: Item[]) { return { palatto: total(items, 'palatto'), carreta: total(items, 'carreta') } }
export function orderTotal(order: Order) { return Math.max(0, total(order.items) + (order.adjustment || 0)) }
export function splitTotal(items: Item[], amount: number) {
  const base = split(items)
  const itemsTotal = base.palatto + base.carreta
  if (itemsTotal <= 0 || amount === itemsTotal) return base
  const palatto = Math.round(amount * base.palatto / itemsTotal)
  return { palatto, carreta: amount - palatto }
}
export function orderSplit(order: Order) { return splitTotal(order.items, orderTotal(order)) }

export function orderService(order: Order): string {
  const quantity = order.items.reduce((sum, item) => sum + item.quantity, 0)
  const takeaway = order.items.reduce((sum, item) => sum + Math.min(item.quantity, item.takeaway_quantity || 0), 0)
  if (!takeaway) return 'Para servir'
  if (takeaway >= quantity) return 'Para llevar'
  return `${takeaway} de ${quantity} para llevar`
}

export function orderPrepWorkload(items: Item[]): number {
  const food = new Map<string, number>()
  for (const item of items) {
    if (itemIsDrink(item) || item.quantity <= 0) continue
    food.set(item.product_id, (food.get(item.product_id) || 0) + item.quantity)
  }
  if (!food.size) return 0
  const units = [...food.values()].reduce((sum, quantity) => sum + quantity, 0)
  return Math.min(240, 10 + Math.max(0, food.size - 1) * 5 + Math.max(0, units - food.size) * 2)
}

export function recommendedPrepMinutes(order: Order, orders: Order[]): number {
  const duration = orderPrepWorkload
  const now = Date.now()
  let queueEnd = now
  const active = orders.filter(candidate => !candidate.delivered_at && candidate.status === 'en_proceso' && candidate.id !== order.id && candidate.items.some(item => !itemIsDrink(item)))
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
  for (const candidate of active) {
    const readyAt = candidate.ready_at ? new Date(candidate.ready_at).getTime() : 0
    if (readyAt > now) queueEnd = Math.max(queueEnd, readyAt)
    else if (!candidate.accepted_at) queueEnd += duration(candidate.items) * 60_000
  }
  const queuedMinutes = Math.ceil(Math.max(0, queueEnd - now) / 60_000)
  return queuedMinutes + duration(order.items)
}

