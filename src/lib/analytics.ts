import { itemIsDrink, itemTotal, orderSplit, orderTotal } from './domain'
import type { Business, Method, Movement, Order, OrderPayment, Product } from './domain'

export type RangeKey = 'hoy' | 'ayer' | '7d' | 'quincena' | 'mes' | 'todo'
export type DateRange = { start: string; end: string }
type ReportRange = RangeKey | DateRange

export const rangeLabels: Record<RangeKey, string> = {
  hoy: 'Hoy',
  ayer: 'Ayer',
  '7d': 'Semana',
  quincena: 'Quincena',
  mes: 'Este mes',
  todo: 'Todo',
}

export const TZ = 'America/Guayaquil'

/** Calendar day (YYYY-MM-DD) in the restaurant timezone. */
const dayFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
})

export function dayKey(value: string | Date): string {
  return dayFormatter.format(new Date(value))
}

/** Hour of day (0-23) in the restaurant timezone. */
export function hourInTz(value: string | Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(value))
  const hour = parts.find(part => part.type === 'hour')?.value ?? '0'
  return Number(hour) % 24
}

export function shiftDay(key: string, days: number): string {
  const [year, month, day] = key.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day + days))
  return date.toISOString().slice(0, 10)
}

export type HistoryGrouping = 'day' | 'week'

export function historyGroup(day: string, grouping: HistoryGrouping): string {
  if (grouping === 'day') return day
  const weekday = new Date(day + 'T00:00:00Z').getUTCDay()
  return shiftDay(day, -((weekday + 6) % 7))
}

const historyDate = new Intl.DateTimeFormat('es-EC', {
  timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
})

export function historyGroupLabel(key: string, grouping: HistoryGrouping): string {
  const start = historyDate.format(new Date(key + 'T00:00:00Z'))
  if (grouping === 'day') return start
  const end = historyDate.format(new Date(shiftDay(key, 6) + 'T00:00:00Z'))
  return `Semana del ${start} al ${end}`
}

export function rangeDays(range: ReportRange, now = new Date()): string[] {
  if (typeof range !== 'string') {
    const days: string[] = []
    for (let day = range.start; day <= range.end; day = shiftDay(day, 1)) days.push(day)
    return days
  }
  const today = dayKey(now)
  if (range === 'hoy') return [today]
  if (range === 'ayer') return [shiftDay(today, -1)]
  if (range === '7d') return Array.from({ length: 7 }, (_, i) => shiftDay(today, i - 6))
  if (range === 'quincena') {
    const day = Number(today.slice(8, 10))
    const start = `${today.slice(0, 7)}-${day <= 15 ? '01' : '16'}`
    const days: string[] = []
    for (let current = start; current <= today; current = shiftDay(current, 1)) days.push(current)
    return days
  }
  if (range === 'mes') {
    const start = `${today.slice(0, 7)}-01`
    const days: string[] = []
    for (let day = start; day <= today; day = shiftDay(day, 1)) days.push(day)
    return days
  }
  return []
}

/** New Colas entries track a subset of the sale already charged in Palatto. */
export function isOrderCharge(movement: Movement): movement is Movement & { order_id: string } {
  return movement.order_id !== null && movement.kind === 'cobro'
    && (movement.business !== 'carreta' || !movement.reason.startsWith('Seguimiento de Colas · '))
}

export function isOrderAmountCorrection(movement: Pick<Movement, 'order_id' | 'deleted_order_id' | 'kind' | 'reason' | 'business'>): boolean {
  return Boolean(movement.order_id || movement.deleted_order_id) && movement.business === 'palatto'
    && movement.kind === 'correccion' && movement.reason.startsWith('Corrección de importe #')
}

export function isOrderMethodCorrection(movement: Movement): boolean {
  return movement.kind === 'correccion' && movement.reason.startsWith('Corrección de medio #')
}

export function isOrderVoid(movement: Pick<Movement, 'deleted_order_id' | 'kind' | 'reason'>): boolean {
  return Boolean(movement.deleted_order_id) && movement.kind === 'correccion' && movement.reason.startsWith('Anulación de cobro #')
}

export function dailyCashSummary(movements: Movement[], orders: Order[], day: string) {
  const lastMethodCorrection = new Map<string, number>()
  for (const movement of movements) {
    if (!movement.order_id || !isOrderMethodCorrection(movement)) continue
    const at = Date.parse(movement.created_at)
    if (at > (lastMethodCorrection.get(movement.order_id) ?? -Infinity)) {
      lastMethodCorrection.set(movement.order_id, at)
    }
  }
  const correctedMethods = new Map<string, { method: Method; at: number }>()
  for (const order of orders) {
    const at = lastMethodCorrection.get(order.id)
    if (order.paid && order.method && at !== undefined) correctedMethods.set(order.id, { method: order.method, at })
  }

  const balances = { efectivo: 0, transferencia: 0 }
  const collected = { efectivo: 0, transferencia: 0 }
  const activity: Movement[] = []
  const dates = new Set<string>()
  let expenses = 0
  for (const movement of movements) {
    if (movement.business !== 'palatto') continue
    const date = dayKey(movement.created_at)
    dates.add(date)
    if (date <= day) balances[movement.method] += movement.amount
    if (date !== day) continue
    activity.push(movement)
    if (movement.kind === 'gasto') expenses -= movement.amount
    if (movement.kind === 'cobro' || isOrderAmountCorrection(movement)
      || (movement.deleted_order_id && movement.kind === 'correccion')) {
      let method = movement.method
      const corrected = movement.order_id && correctedMethods.get(movement.order_id)
      // Reclassify each original payment on its own day. Caja still books the
      // actual correction entries on the day they were made.
      if (corrected && Date.parse(movement.created_at) <= corrected.at) {
        method = corrected.method
      }
      collected[method] += movement.amount
    }
  }
  return { balances, collected, dates, expenses, activity }
}

export function correctedOrderPayments(movements: Movement[]): Map<string, Record<Method, number>> {
  const amounts = new Map<string, Record<Method, number>>()
  for (const movement of movements) {
    if (movement.order_id && isOrderMethodCorrection(movement)) {
      amounts.set(movement.order_id, { efectivo: 0, transferencia: 0 })
    }
  }
  if (!amounts.size) return amounts
  for (const movement of movements) {
    const payment = movement.order_id && amounts.get(movement.order_id)
    if (!payment) continue
    if (isOrderCharge(movement) || isOrderAmountCorrection(movement) || isOrderMethodCorrection(movement)
      || (movement.kind === 'correccion' && (movement.reason.startsWith('Corrección #')
        || movement.reason.startsWith('Reclasificación de bebida del pedido #')))) {
      payment[movement.method] += movement.amount
    }
  }
  return amounts
}

/** Last charge for a paid order is when the account was fully settled. */
export function paymentTimes(movements: Movement[]): Map<string, string> {
  const times = new Map<string, string>()
  for (const movement of movements) {
    if (!isOrderCharge(movement)) continue
    const current = times.get(movement.order_id)
    if (!current || movement.created_at > current) times.set(movement.order_id, movement.created_at)
  }
  return times
}

export function paidDate(order: Order, paidAt?: Map<string, string>): string {
  return order.paid_at || paidAt?.get(order.id) || order.created_at
}

export function ordersInRange(orders: Order[], range: ReportRange, now = new Date(), paidAt?: Map<string, string>): Order[] {
  const paid = orders.filter(order => order.paid)
  if (range === 'todo') return paid
  const allowed = new Set(rangeDays(range, now))
  return paid.filter(order => allowed.has(dayKey(paidDate(order, paidAt))))
}

export function reportCash(movements: Movement[], period: DateRange, method?: Method) {
  const balances = { efectivo: 0, transferencia: 0 }
  let expenses = 0
  let expenseCount = 0
  for (const movement of movements) {
    if (movement.business !== 'palatto') continue
    const day = dayKey(movement.created_at)
    if (day > period.end) continue
    balances[movement.method] += movement.amount
    if (day >= period.start && movement.kind === 'gasto' && (!method || movement.method === method)) {
      expenses -= movement.amount
      expenseCount++
    }
  }
  return { balances, expenses, expenseCount }
}

export interface ProductSales {
  productId: string
  name: string
  business: Business
  category: string
  quantity: number
  revenue: number
}

export interface BusinessSales {
  revenue: number
  orders: number
  items: number
}

export interface MethodSales {
  revenue: number
  orders: number
}

export interface HourSales {
  hour: number
  revenue: number
  orders: number
}

export interface DailySales {
  day: string
  revenue: number
  orders: number
}

export interface Analytics {
  orders: number
  revenue: number
  drinksRevenue: number
  itemsSold: number
  averageTicket: number
  byBusiness: Record<Business, BusinessSales>
  byMethod: Record<Method, MethodSales>
  byHour: HourSales[]
  byDay: Map<string, DailySales>
  byProduct: ProductSales[]
  byCategory: { category: string; quantity: number; revenue: number }[]
  peakHour: HourSales | null
}

function paymentAmounts(selected: Order[], payments: OrderPayment[], movements: Movement[]) {
  const splitByOrder = new Map<string, OrderPayment[]>()
  for (const payment of payments) {
    const list = splitByOrder.get(payment.order_id) || []
    list.push(payment)
    splitByOrder.set(payment.order_id, list)
  }

  const mixedOrderIds = new Set(selected.filter(order => order.mixed_payment).map(order => order.id))
  const mixedAmounts = new Map<string, Record<Method, number>>()
  const corrections = new Map<string, Record<Method, number>>()
  const correctedPayments = correctedOrderPayments(movements)
  for (const movement of movements) {
    if (movement.order_id && isOrderAmountCorrection(movement)) {
      const amounts = corrections.get(movement.order_id) ?? { efectivo: 0, transferencia: 0 }
      amounts[movement.method] += movement.amount
      corrections.set(movement.order_id, amounts)
    }
    if (!isOrderCharge(movement) || !mixedOrderIds.has(movement.order_id)) continue
    const amounts = mixedAmounts.get(movement.order_id) ?? { efectivo: 0, transferencia: 0 }
    amounts[movement.method] += movement.amount
    mixedAmounts.set(movement.order_id, amounts)
  }

  const result = new Map<string, Record<Method, number>>()
  for (const order of selected) {
    const corrected = correctedPayments.get(order.id)
    const amounts = { ...(corrected ?? mixedAmounts.get(order.id) ?? { efectivo: 0, transferencia: 0 }) }
    if (!corrected && !mixedAmounts.has(order.id)) {
      const split = splitByOrder.get(order.id)
      const correction = corrections.get(order.id)
      if (split) {
        for (const payment of split) amounts[payment.method] += payment.amount
      } else if (order.method) {
        amounts[order.method] = orderTotal(order) - ((correction?.efectivo ?? 0) + (correction?.transferencia ?? 0))
      }
    }
    const correction = corrected ? undefined : corrections.get(order.id)
    if (correction) {
      amounts.efectivo += correction.efectivo
      amounts.transferencia += correction.transferencia
    }
    result.set(order.id, amounts)
  }
  return result
}

export function analyze(orders: Order[], products: Product[], range: ReportRange, now = new Date(), paidAt?: Map<string, string>, payments: OrderPayment[] = [], movements: Movement[] = [], method?: Method): Analytics {
  const selected = ordersInRange(orders, range, now, paidAt)
  const categoryByProduct = new Map(products.map(product => [product.id, product.category || 'General']))
  const amountsByOrder = paymentAmounts(selected, payments, movements)
  const byBusiness: Record<Business, BusinessSales> = {
    palatto: { revenue: 0, orders: 0, items: 0 },
    carreta: { revenue: 0, orders: 0, items: 0 },
  }
  const byMethod: Record<Method, MethodSales> = {
    efectivo: { revenue: 0, orders: 0 },
    transferencia: { revenue: 0, orders: 0 },
  }
  const byHour: HourSales[] = Array.from({ length: 24 }, (_, hour) => ({ hour, revenue: 0, orders: 0 }))
  const byDay = new Map<string, DailySales>()
  const productMap = new Map<string, ProductSales>()
  const categoryMap = new Map<string, { category: string; quantity: number; revenue: number }>()
  let revenue = 0
  let drinksRevenue = 0
  let itemsSold = 0
  let orderCount = 0

  for (const order of selected) {
    const amounts = amountsByOrder.get(order.id)!
    const orderRevenue = method ? amounts[method] : orderTotal(order)
    if (method && !orderRevenue) continue
    orderCount++
    revenue += orderRevenue
    for (const key of ['efectivo', 'transferencia'] as const) {
      if (!amounts[key] || (method && key !== method)) continue
      byMethod[key].revenue += amounts[key]
      byMethod[key].orders++
    }
    const time = paidDate(order, paidAt)
    const hour = hourInTz(time)
    const day = dayKey(time)
    const daily = byDay.get(day) ?? { day, revenue: 0, orders: 0 }
    daily.revenue += orderRevenue
    daily.orders++
    byDay.set(day, daily)
    byHour[hour].revenue += orderRevenue
    byHour[hour].orders += 1
    if (method) continue
    const allocation = orderSplit(order)
    drinksRevenue += allocation.carreta
    const seenBusinesses = new Set<Business>()
    for (const item of order.items) {
      const lineRevenue = itemTotal(item)
      itemsSold += item.quantity
      byBusiness[item.business].items += item.quantity
      seenBusinesses.add(item.business)

      const category = categoryByProduct.get(item.product_id) || 'Otros'
      const productRow = productMap.get(item.product_id) || {
        productId: item.product_id,
        name: item.name,
        business: item.business,
        category,
        quantity: 0,
        revenue: 0,
      }
      productRow.quantity += item.quantity
      productRow.revenue += lineRevenue
      productMap.set(item.product_id, productRow)

      const categoryRow = categoryMap.get(category) || { category, quantity: 0, revenue: 0 }
      categoryRow.quantity += item.quantity
      categoryRow.revenue += lineRevenue
      categoryMap.set(category, categoryRow)
    }
    for (const business of seenBusinesses) {
      byBusiness[business].revenue += allocation[business]
      byBusiness[business].orders += 1
    }
  }

  const validHours = byHour.filter(hour => hour.revenue > 0)
  const peakHour = validHours.length
    ? validHours.reduce((best, hour) => (hour.revenue > best.revenue ? hour : best))
    : null

  return {
    orders: orderCount,
    revenue,
    drinksRevenue,
    itemsSold,
    averageTicket: orderCount ? Math.round(revenue / orderCount) : 0,
    byBusiness,
    byMethod,
    byHour,
    byDay,
    byProduct: [...productMap.values()].sort((a, b) => b.revenue - a.revenue || b.quantity - a.quantity),
    byCategory: [...categoryMap.values()].sort((a, b) => b.revenue - a.revenue),
    peakHour,
  }
}

/** Revenue and orders for the last `days` calendar days, oldest first, zero-filled. */
export function dailyTrend(orders: Order[], days = 14, now = new Date(), paidAt?: Map<string, string>): DailySales[] {
  const keys = Array.from({ length: days }, (_, i) => shiftDay(dayKey(now), i - (days - 1)))
  const index = new Map(keys.map((day, i) => [day, i]))
  const series = keys.map(day => ({ day, revenue: 0, orders: 0 }))
  for (const order of orders) {
    if (!order.paid) continue
    const position = index.get(dayKey(paidDate(order, paidAt)))
    if (position === undefined) continue
    series[position].revenue += orderTotal(order)
    series[position].orders += 1
  }
  return series
}

export function peakHourLabel(hour: number): string {
  const start = String(hour).padStart(2, '0')
  const end = String((hour + 1) % 24).padStart(2, '0')
  return `${start}:00 – ${end}:00`
}

export function salesCsv(orders: Order[], products: Product[], range: ReportRange, now = new Date(), paidAt?: Map<string, string>, payments: OrderPayment[] = [], movements: Movement[] = [], method?: Method): string {
  const categoryByProduct = new Map(products.map(product => [product.id, product.category || 'General']))
  const splitOrders = new Set(payments.map(payment => payment.order_id))
  const correctedPayments = correctedOrderPayments(movements)
  const selected = ordersInRange(orders, range, now, paidAt)
  const amounts = method ? paymentAmounts(selected, payments, movements) : undefined
  const rows = [method ? ['Fecha', 'Hora', 'Pedido', 'Cliente', 'Importe', 'Pago'] : ['Fecha', 'Hora', 'Pedido', 'Cliente', 'Negocio', 'Categoria', 'Producto', 'Cantidad', 'Precio unitario', 'Total', 'Pago']]
  const timeFormat = new Intl.DateTimeFormat('es-EC', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  for (const order of selected) {
    const paidTime = paidDate(order, paidAt)
    const date = dayKey(paidTime)
    const time = timeFormat.format(new Date(paidTime))
    if (method) {
      const amount = amounts?.get(order.id)?.[method]
      if (amount) rows.push([date, time, String(order.number), order.customer, (amount / 100).toFixed(2), method === 'efectivo' ? 'Efectivo' : 'Transferencia'])
      continue
    }
    const corrected = correctedPayments.get(order.id)
    const paymentLabel = corrected
      ? corrected.efectivo && corrected.transferencia ? 'Combinado' : corrected.transferencia ? 'Transferencia' : 'Efectivo'
      : order.mixed_payment ? 'Combinado' : splitOrders.has(order.id) ? 'Dividido' : order.method === 'transferencia' ? 'Transferencia' : 'Efectivo'
    for (const item of order.items) {
      rows.push([
        date,
        time,
        String(order.number),
        order.customer,
        itemIsDrink(item) ? 'Aguas y colas' : 'Palatto',
        categoryByProduct.get(item.product_id) || 'Otros',
        item.name,
        String(item.quantity),
        (item.price / 100).toFixed(2),
        (itemTotal(item) / 100).toFixed(2),
        paymentLabel,
      ])
    }
    if (order.adjustment) {
      rows.push([
        date,
        time,
        String(order.number),
        order.customer,
        'Ajuste',
        'Ajuste de total',
        'Ajuste de total',
        '1',
        (order.adjustment / 100).toFixed(2),
        (order.adjustment / 100).toFixed(2),
        paymentLabel,
      ])
    }
  }
  return rows.map(row => row.map(cell => `"${cell.replaceAll('"', '""')}"`).join(',')).join('\r\n')
}
