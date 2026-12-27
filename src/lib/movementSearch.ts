import { cashAccountLabels, cents, orderTotal } from './domain'
import type { CashAccount, Movement, MovementKind, Order } from './domain'

export const movementAccountLabels = { ...cashAccountLabels, extra: 'Saldo extra' }
export type MovementAccount = CashAccount | 'extra'

export const movementKindLabel = (kind: MovementKind) => ({
  ingreso: 'Ingreso',
  gasto: 'Gasto',
  retiro: 'Retiro',
  cobro: 'Cobro',
  correccion: 'Corrección',
  transferencia: 'Transferencia',
}[kind])

function normalize(text: string) {
  return text.toLocaleLowerCase('es').normalize('NFD').replace(/\p{M}/gu, '')
}

function parseAmount(term: string) {
  const match = /^([+\-−]?)\$?(\d[\d.,]*)$/.exec(term)
  if (!match) return
  const [, sign, number] = match
  let normalized: string
  if (/^\d+(?:[.,]\d{1,2})?$/.test(number)) normalized = number.replace(',', '.')
  else if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(number)) normalized = number.replaceAll('.', '').replace(',', '.')
  else if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(number)) normalized = number.replaceAll(',', '')
  else return
  const amount = cents(normalized)
  if (Number.isSafeInteger(amount)) return { amount, sign }
}

export function createMovementMatcher(search: string, hideAmounts = false) {
  const terms = normalize(search).trim().replace(/\$\s+(?=\d)/g, '$').split(/\s+/)
    .filter(Boolean).map(text => ({ text, value: hideAmounts ? undefined : parseAmount(text) }))
  return (movement: Omit<Movement, 'method'> & { method: MovementAccount }, order?: Order, actorName?: string) => {
    const description = normalize([
      movement.reason, movementKindLabel(movement.kind), movement.method, movementAccountLabels[movement.method],
      actorName, order?.customer, !hideAmounts && order ? '#' + order.number : '',
    ].join(' '))
    return terms.every(({ text, value }) => {
      if (description.includes(text)) return true
      if (!value) return false
      const { amount, sign } = value
      const matches = (candidate: number) => (sign === '+' ? candidate >= 0 : sign ? candidate < 0 : true)
        && Math.abs(candidate) === amount
      return matches(movement.amount) || Boolean(movement.kind === 'cobro' && order?.paid && matches(orderTotal(order)))
    })
  }
}
