import assert from 'node:assert/strict'
import test from 'node:test'
import type { Movement, Order } from '../src/lib/domain'
import { createMovementMatcher } from '../src/lib/movementSearch'

const movement: Movement = {
  id: 'expense', order_id: null, business: 'palatto', amount: -625, method: 'transferencia',
  reason: 'Compra de café molido', kind: 'gasto', created_at: '2026-12-05T12:00:00Z',
}

test('Busca palabras sin tildes y combina descripción, tipo, medio, persona e importe', () => {
  assert.ok(createMovementMatcher('CAFE gasto pichincha jair 6,25')(movement, undefined, 'Jair Suárez'))
  assert.ok(createMovementMatcher('molido compra')(movement))
  assert.equal(createMovementMatcher('café efectivo')(movement), false)
})

test('Busca importes exactos con coma o punto, símbolo, signo y separadores de miles', () => {
  for (const value of ['6,25', '6.25', '$ 6,25', '−$6,25']) {
    assert.ok(createMovementMatcher(value)(movement), value)
  }
  for (const value of ['+6,25', '16,25', '6,2', '6,,25']) {
    assert.equal(createMovementMatcher(value)(movement), false, value)
  }
  for (const value of ['$1.234,56', '1,234.56', '1234.56']) {
    assert.ok(createMovementMatcher(value)({ ...movement, amount: -123456 }), value)
  }
  assert.equal(createMovementMatcher('6,25', true)(movement), false)
})

test('Encuentra el total de un pedido pagado además del importe parcial del cobro', () => {
  const order: Order = {
    id: 'order', number: 42, customer: 'Pedido', notes: '', status: 'completado', paid: true,
    method: 'transferencia', receipt: null, created_at: movement.created_at, version: 1,
    items: [{ product_id: 'product', name: 'Hamburguesa', quantity: 1, price: 950, business: 'palatto' }],
  }
  const payment: Movement = { ...movement, order_id: order.id, kind: 'cobro', amount: 625, reason: 'Cobro parcial' }
  assert.ok(createMovementMatcher('parcial #42 9,50')(payment, order))
  assert.ok(createMovementMatcher('6,25')(payment, order))
  assert.equal(createMovementMatcher('9,50')(payment, { ...order, paid: false }), false)
})
