export const notificationActions = {
  "orders": {
    "order_created": "Pedido nuevo",
    "order_updated": "Pedido editado",
    "order_paid": "Pedido cobrado",
    "order_delivered": "Pedido entregado",
    "split_payment": "Pago dividido",
    "order_deleted": "Pedido eliminado"
  },
  "cash": {
    "cash_movement": "Movimiento de caja",
    "cash_transfer": "Transferencia entre cuentas",
    "cash_reconciled": "Cuadre de caja"
  },
  "menu": {
    "product_saved": "Cambio de producto",
    "product_photo_saved": "Cambio de foto"
  },
  "supplies": {
    "supply_saved": "Cambio de insumo",
    "supply_movement": "Movimiento de insumo",
    "supply_purchase_created": "Compra registrada",
    "supply_purchase_paid": "Compra pagada",
    "supply_purchase_pending": "Compra pendiente",
    "supply_purchase_received": "Compra recibida"
  },
  "account": {
    "user_saved": "Cambio de cuenta",
    "password_changed": "Cambio de contraseña",
    "password_reset": "Restablecimiento de contraseña"
  }
} as const
const defaults = { orders: true, cash: true, menu: false, supplies: false, account: false }
export type NotificationPreferences = Record<string, boolean>

export function normalizePreferences(value: unknown): NotificationPreferences {
  const stored = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const preferences: NotificationPreferences = {}
  for (const group of Object.keys(notificationActions) as (keyof typeof notificationActions)[]) {
    const fallback = typeof stored[group] === 'boolean' ? stored[group] : defaults[group]
    for (const action of Object.keys(notificationActions[group])) {
      preferences[action] = typeof stored[action] === 'boolean' ? stored[action] : fallback
    }
  }
  return preferences
}
