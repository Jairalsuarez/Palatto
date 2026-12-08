import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyze, dailyCashSummary, dailyTrend, dayKey, hourInTz, paymentTimes, peakHourLabel, rangeDays, reportCash, salesCsv } from '../src/lib/analytics.ts'
import type { Item, Movement, Order, OrderPayment, Product } from '../src/lib/domain'

const products: Product[] = [
  { id: 'p1', name: 'Hamburguesa', price: 700, business: 'palatto', category: 'Comida', active: true },
  { id: 'p2', name: 'Sorbete', price: 200, business: 'carreta', category: 'Postres', active: true },
]
const item = (product: Product, quantity: number, price = product.price): Item => ({
  product_id: product.id,
  name: product.name,
  price,
  quantity,
  business: product.business,
})
let counter = 0
function order(at: string, items: Item[], paid = true, method: 'efectivo' | 'transferencia' = 'efectivo'): Order {
  counter += 1
  return {
    id: `o${counter}`,
    number: counter,
    customer: `Mesa ${counter}`,
    notes: '',
    items,
    status: paid ? 'completado' : 'en_proceso',
    paid,
    method: paid ? method : null,
    receipt: null,
    created_at: at,
    version: 1,
  }
}

test('Analítica: zona horaria de Ecuador y rangos de días', () => {
  assert.equal(dayKey('2026-11-11T02:00:00.000Z'), '2026-11-10')
  assert.equal(dayKey('2026-11-11T15:30:00.000Z'), '2026-11-11')
  assert.equal(hourInTz('2026-11-11T15:30:00.000Z'), 10)
  assert.deepEqual(rangeDays('hoy', new Date('2026-11-11T15:00:00Z')), ['2026-11-11'])
  assert.deepEqual(rangeDays('7d', new Date('2026-11-11T15:00:00Z')), [
    '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11',
  ])
  assert.deepEqual(rangeDays('mes', new Date('2026-11-03T15:00:00Z')), ['2026-11-01', '2026-11-02', '2026-11-03'])
  assert.equal(peakHourLabel(20), '20:00 – 21:00')
})

test('Analítica: ventas, negocios, medios de pago, productos y picos por hora', () => {
  const orders = [
    order('2026-11-11T15:10:00Z', [item(products[0], 2), item(products[1], 1)]), // 10:10 Ecuador
    order('2026-11-11T23:40:00Z', [item(products[0], 1, 750)], true, 'transferencia'), // 18:40
    order('2026-11-11T23:50:00Z', [item(products[1], 3)]), // 18:50
    order('2026-11-11T16:00:00Z', [item(products[0], 5)], false), // no cobrado, se ignora
    order('2026-11-10T15:00:00Z', [item(products[0], 9)]), // ayer
  ]
  const today = analyze(orders, products, 'hoy', new Date('2026-11-12T04:00:00Z'))
  assert.equal(today.orders, 3)
  assert.equal(today.revenue, 700 * 2 + 200 + 750 + 200 * 3)
  assert.equal(today.drinksRevenue, 200 + 200 * 3)
  assert.equal(today.itemsSold, 7)
  assert.equal(today.averageTicket, Math.round(today.revenue / 3))
  assert.deepEqual(today.byBusiness.palatto, { revenue: 2150, orders: 2, items: 3 })
  assert.deepEqual(today.byBusiness.carreta, { revenue: 800, orders: 2, items: 4 })
  assert.deepEqual(today.byMethod.efectivo, { revenue: 2200, orders: 2 })
  assert.deepEqual(today.byMethod.transferencia, { revenue: 750, orders: 1 })
  assert.equal(today.byProduct[0].name, 'Hamburguesa')
  assert.equal(today.byProduct[0].quantity, 3)
  assert.equal(today.byProduct[0].category, 'Comida')
  assert.equal(today.byCategory[0].revenue, 2150)
  assert.equal(today.peakHour?.hour, 10)
  assert.equal(today.byHour[10].revenue, 1600)
  assert.equal(today.byHour[18].revenue, 1350)
  assert.equal(analyze(orders, products, 'todo', new Date('2026-11-12T04:00:00Z')).orders, 4)
  assert.equal(analyze(orders, products, 'ayer', new Date('2026-11-12T04:00:00Z')).revenue, 6300)
})

test('Analítica: la venta cuenta el día y la hora en que se cobró', () => {
  const late = order('2026-11-12T04:30:00Z', [item(products[0], 1)]) // 23:30 del 11
  const paidAt = paymentTimes([
    { id: 'm1', business: 'palatto', amount: 700, method: 'efectivo', reason: 'Cobro de pedido', kind: 'cobro', order_id: late.id, created_at: '2026-11-12T05:30:00Z' }, // 00:30 del 12
  ])
  const now = new Date('2026-11-12T18:00:00Z')
  assert.equal(analyze([late], products, 'hoy', now).orders, 0)
  const today = analyze([late], products, 'hoy', now, paidAt)
  assert.equal(today.orders, 1)
  assert.equal(today.peakHour?.hour, 0)
  assert.equal(dailyTrend([late], 2, now, paidAt)[1].revenue, 700)
  assert.equal(dailyTrend([late], 2, now, paidAt)[0].revenue, 0)
})

test('Analítica: el total ajustado se refleja en ventas y CSV sin motivo obligatorio', () => {
  const adjusted = order('2026-11-11T15:10:00Z', [item(products[0], 2), item(products[1], 1)])
  adjusted.adjustment = -100
  const today = analyze([adjusted], products, 'hoy', new Date('2026-11-12T04:00:00Z'))
  assert.equal(today.revenue, 1500)
  assert.equal(today.drinksRevenue, 200)
  assert.deepEqual(today.byBusiness.palatto, { revenue: 1300, orders: 1, items: 2 })
  assert.deepEqual(today.byBusiness.carreta, { revenue: 200, orders: 1, items: 1 })
  assert.equal(today.byHour[10].revenue, 1500)
  const csv = salesCsv([adjusted], products, 'hoy', new Date('2026-11-11T18:00:00Z'))
  assert.match(csv, /Ajuste de total/)
  assert.match(csv, /"-1.00"/)
})

test('Analítica: el seguimiento de Colas no duplica el cobro ni altera su fecha', () => {
  const current = order('2026-11-11T23:00:00Z', [item(products[0], 1), item(products[1], 1)])
  current.mixed_payment = true
  const legacy = order('2026-11-11T23:30:00Z', [item(products[0], 1), item(products[1], 1)])
  legacy.mixed_payment = true
  const payments: Movement[] = [
    { id: 'cash', order_id: current.id, business: 'palatto', kind: 'cobro', method: 'efectivo', amount: 500, reason: 'Cobro de pedido', created_at: '2026-11-11T23:00:00Z' },
    { id: 'transfer', order_id: current.id, business: 'palatto', kind: 'cobro', method: 'transferencia', amount: 400, reason: 'Cobro de pedido', created_at: '2026-11-11T23:00:00Z' },
    { id: 'tracking', order_id: current.id, business: 'carreta', kind: 'cobro', method: 'efectivo', amount: 200, reason: 'Seguimiento de Colas · Pedido', created_at: '2026-11-12T05:00:00Z' },
    { id: 'legacy-food', order_id: legacy.id, business: 'palatto', kind: 'cobro', method: 'efectivo', amount: 700, reason: 'Cobro de pedido', created_at: '2026-11-11T23:30:00Z' },
    { id: 'legacy-drinks', order_id: legacy.id, business: 'carreta', kind: 'cobro', method: 'transferencia', amount: 200, reason: 'Cobro de pedido', created_at: '2026-11-11T23:30:00Z' },
  ]
  const times = paymentTimes(payments)
  assert.equal(times.get(current.id), '2026-11-11T23:00:00Z')
  const report = analyze([current, legacy], products, 'hoy', new Date('2026-11-11T23:30:00Z'), times, [], payments)
  assert.equal(report.revenue, 1800)
  assert.equal(report.drinksRevenue, 400)
  assert.deepEqual(report.byMethod, {
    efectivo: { revenue: 1200, orders: 2 },
    transferencia: { revenue: 600, orders: 2 },
  })
})

test('Analítica: tendencia diaria y exportación CSV', () => {
  const orders = [order('2026-11-11T15:10:00Z', [item(products[0], 2), item(products[1], 1)])]
  const trend = dailyTrend(orders, 3, new Date('2026-11-11T18:00:00Z'))
  assert.deepEqual(trend.map(day => day.day), ['2026-11-09', '2026-11-10', '2026-11-11'])
  assert.deepEqual(trend.map(day => day.revenue), [0, 0, 1600])
  const csv = salesCsv(orders, products, 'hoy', new Date('2026-11-11T18:00:00Z'))
  assert.match(csv, /"2026-11-11"/)
  assert.match(csv, /"Hamburguesa","2"/)
  assert.match(csv, /"14.00"/)
  assert.match(csv, /"Transferencia"|"Efectivo"/)
})

test('Resumen diario: reclasifica ventas en su fecha y aplica a Caja las correcciones en el día del movimiento', () => {
  const previousTime = '2026-12-08T04:30:00Z' // 23:30 del día 7 en Ecuador.
  const saleTime = '2026-12-08T18:00:00Z'
  const correctionTime = '2026-12-08T19:00:00Z'
  const old = order(previousTime, [item(products[0], 1, 625)], true, 'transferencia')
  const current = order(saleTime, [item(products[0], 1, 400)], true, 'transferencia')
  const unchanged = order(saleTime, [item(products[0], 1, 250)])
  const oldCharge: Movement = { id: 'old', order_id: old.id, business: 'palatto', kind: 'cobro', method: 'efectivo', amount: 625, reason: 'Cobro de pedido', created_at: previousTime }
  const sale: Movement = { ...oldCharge, id: 'sale', order_id: current.id, amount: 400, created_at: saleTime }
  const movements = [
    oldCharge,
    sale,
    { ...sale, id: 'other', order_id: unchanged.id, amount: 250 },
    { ...sale, id: 'drink', business: 'carreta' as const, amount: 100, reason: 'Seguimiento de Colas · Cobro' },
    ...[oldCharge, sale].flatMap(entry => {
      const debit: Movement = { ...entry, id: entry.id + '-out', kind: 'correccion', amount: -entry.amount, reason: 'Corrección de medio #1', created_at: correctionTime }
      return [debit, { ...debit, id: entry.id + '-in', method: 'transferencia' as const, amount: entry.amount }]
    }),
    { ...sale, id: 'refund', kind: 'correccion' as const, amount: -50, method: 'transferencia' as const, reason: 'Corrección de importe #1', created_at: '2026-12-08T20:00:00Z' },
  ]
  const orders = [old, current, unchanged]
  const previous = dailyCashSummary(movements, orders, '2026-12-07')
  assert.deepEqual(previous.collected, { efectivo: 0, transferencia: 625 })
  assert.deepEqual(previous.balances, { efectivo: 625, transferencia: 0 })
  const today = dailyCashSummary(movements, orders, '2026-12-08')
  assert.deepEqual(today.collected, { efectivo: 250, transferencia: 350 })
  assert.deepEqual(today.balances, { efectivo: 250, transferencia: 975 })
  assert.equal(today.activity.length, 7)
})

test('Reportes: filtra un cobro mixto y reconstruye el saldo al cierre en hora de Ecuador', () => {
  const beforeClose = '2026-12-01T04:59:59Z'
  const afterClose = '2026-12-01T05:00:00Z'
  const period = { start: '2026-11-29', end: '2026-11-30' }
  const sale = { ...order(beforeClose, [item(products[0], 1)]), mixed_payment: true }
  const later = order(afterClose, [item(products[0], 1)])
  const cash: Movement = { id: 'cash', order_id: sale.id, business: 'palatto', kind: 'cobro', method: 'efectivo', amount: 300, reason: 'Cobro', created_at: beforeClose }
  const movements: Movement[] = [
    { ...cash, id: 'opening', order_id: null, kind: 'ingreso', amount: 1200, created_at: '2026-11-20T23:00:00Z' },
    cash,
    { ...cash, id: 'transfer', method: 'transferencia', amount: 400 },
    { ...cash, id: 'expense', order_id: null, kind: 'gasto', amount: -25 },
    { ...cash, id: 'tracking', business: 'carreta', amount: 100, reason: 'Seguimiento de Colas · Cobro' },
    { ...cash, id: 'later', order_id: later.id, amount: 700, created_at: afterClose },
  ]
  const splitPayments: OrderPayment[] = []
  const filters = [period, new Date(afterClose), paymentTimes(movements), splitPayments, movements] as const
  const orders = [sale, later]
  const report = analyze(orders, products, ...filters, 'transferencia')
  assert.deepEqual(rangeDays(period), ['2026-11-29', '2026-11-30'])
  assert.equal(report.revenue, 400)
  assert.equal(report.orders, 1)
  assert.equal(report.byDay.get('2026-11-30')?.revenue, 400)
  assert.equal(report.byHour[23].revenue, 400)
  assert.equal(analyze(orders, products, ...filters, 'efectivo').revenue, 300)
  assert.match(salesCsv(orders, products, ...filters, 'transferencia'), /"4.00","Transferencia"/)
  assert.deepEqual(reportCash(movements, period, 'transferencia'), { balances: { efectivo: 1475, transferencia: 400 }, expenses: 0, expenseCount: 0 })
  assert.equal(reportCash(movements, period, 'efectivo').expenses, 25)
})
