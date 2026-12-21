import { normalizePreferences } from '../_shared/notificationPreferences.ts'
import { pickupNotices } from '../_shared/pickupNotices.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'

const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Content-Type': 'application/json' }
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers })

function allowedEndpoint(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && (
      url.hostname === 'fcm.googleapis.com' || url.hostname === 'push.services.mozilla.com' || url.hostname.endsWith('.push.services.mozilla.com') ||
      url.hostname.endsWith('.notify.windows.com') || url.hostname.endsWith('.push.apple.com'))
  } catch { return false }
}

const uuid = (value: unknown): value is string => typeof value === 'string'
  && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)

async function sendPickupNotice(admin: ReturnType<typeof createClient>, orderId: string, event: keyof typeof pickupNotices) {
  try {
    const now = new Date().toISOString()
    const { data: link, error: linkError } = await admin.from('pickup_tracking_links')
      .select('token, orders!inner(delivered_at)').eq('order_id', orderId).gt('expires_at', now).is('orders.delivered_at', null).maybeSingle()
    if (linkError) throw linkError
    if (!link) return { sent: 0, attempted: 0 }
    const { data: subscriptions, error } = await admin.from('pickup_push_subscriptions')
      .select('endpoint,p256dh,auth').eq('order_id', orderId).eq('token', link.token).gt('expires_at', now)
    if (error) throw error
    const publicKey = Deno.env.get('PALATTO_VAPID_PUBLIC_KEY')
    const privateKey = Deno.env.get('PALATTO_VAPID_PRIVATE_KEY')
    if (!publicKey || !privateKey) return { sent: 0, attempted: subscriptions.length, pushError: true }
    const tag = `palatto-pickup-${link.token}-${event === 'reminder' ? 'ready' : event}`
    const message = JSON.stringify({ ...pickupNotices[event], url: '/#retiro=' + link.token, tag })
    const results = await Promise.all(subscriptions.map(async ({ endpoint, p256dh, auth }) => {
      if (!allowedEndpoint(endpoint)) return false
      try {
        await webpush.sendNotification({ endpoint, keys: { p256dh, auth } }, message, {
          vapidDetails: { subject: Deno.env.get('PALATTO_VAPID_SUBJECT') || 'mailto:admin@palatto.app', publicKey, privateKey },
          TTL: 300, urgency: 'high', timeout: 5000,
        })
        return true
      } catch (error) {
        const status = Number((error as { statusCode?: number }).statusCode)
        if (status === 404 || status === 410) {
          await admin.from('pickup_push_subscriptions').delete().eq('order_id', orderId).eq('token', link.token).eq('endpoint', endpoint)
        }
        return false
      }
    }))
    const sent = results.filter(Boolean).length
    console.info('Entrega de aviso de retiro', { event, sent, attempted: results.length })
    return { sent, attempted: results.length }
  } catch (error) {
    console.error('No se pudo preparar un aviso de retiro', { event, code: (error as { code?: string })?.code })
    return { sent: 0, attempted: 0, pushError: true }
  }
}

async function queuePickupNotice(admin: ReturnType<typeof createClient>, orderId: string, event: keyof typeof pickupNotices) {
  const task = sendPickupNotice(admin, orderId, event)
  const runtime = (globalThis as typeof globalThis & { EdgeRuntime?: { waitUntil(task: Promise<unknown>): void } }).EdgeRuntime
  if (runtime) runtime.waitUntil(task)
  else await task
}

type Details = {
  actorName?: string
  orderId?: string
  movementId?: string
  orderNumber?: number
  customer?: string
  takeaway?: boolean
  items?: number
  itemsSummary?: string
  amount?: number
  method?: string
  kind?: string
  reason?: string
  label?: string
  name?: string
  paid?: boolean
  received?: boolean
  delivered?: boolean
  reconciliationId?: string
  cashBalance?: number
  transferBalance?: number
  countedCash?: number
  countedTransfer?: number
}

const moneyLabel = (value?: number) => typeof value === 'number' && Number.isFinite(value)
  ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Math.abs(value) / 100)
  : ''
const methodLabel = (method?: string) => method === 'transferencia' ? 'transferencia' : 'efectivo'
const orderLabel = (details: Details) => `Pedido${details.orderNumber ? ` #${details.orderNumber}` : ''}${details.customer && details.customer.toLowerCase() !== 'pedido' ? ` · ${details.customer}` : ''}`

function buildNotice(event: string, details: Details) {
  const amount = moneyLabel(details.amount)
  switch (event) {
    case 'order_created':
      return {
        title: 'Pedido nuevo',
        body: `${orderLabel(details)} · ${details.takeaway ? 'Para llevar' : 'Para servir'}${details.itemsSummary ? ` · ${details.itemsSummary}` : ''}${amount ? ` · ${amount}` : ''}`,
        push: true,
      }
    case 'order_updated':
      return { title: 'Pedido actualizado', body: `${orderLabel(details)} se actualizó.`, push: true }
    case 'order_paid':
      return { title: details.delivered ? 'Pedido cobrado y entregado' : 'Pedido cobrado', body: `${orderLabel(details)} · ${amount || 'Cobrado'} en ${details.method === 'efectivo + transferencia' ? 'efectivo y transferencia' : methodLabel(details.method)}${details.delivered ? ' · Entregado' : ''}.`, push: true }
    case 'order_delivered':
      return { title: 'Pedido entregado', body: `${orderLabel(details)} fue marcado como entregado.`, push: true }
    case 'split_payment':
      return { title: 'Pago registrado', body: `${details.label || 'Una persona'} pagó ${amount || 'su parte'} del ${orderLabel(details).toLowerCase()}.`, push: true }
    case 'order_deleted':
      return { title: 'Pedido eliminado', body: `${orderLabel(details)} · ${details.reason || 'Sin motivo'}.`, push: true }
    case 'product_saved':
      return { title: 'Menú actualizado', body: `${details.name || 'Un producto'} fue ${details.reason || 'actualizado'}.`, push: false }
    case 'product_photo_saved':
      return { title: 'Foto del menú', body: 'Se actualizó una foto de producto.', push: false }
    case 'cash_movement': {
      const kind = details.kind === 'gasto' ? 'Gasto' : details.kind === 'retiro' ? 'Retiro' : details.kind === 'ingreso' ? 'Ingreso' : 'Movimiento de caja'
      return {
        title: kind === 'Movimiento de caja' ? kind : `${kind} registrado`,
        body: `${amount || 'Movimiento'}${details.reason ? ` · ${details.reason}` : ''} · ${methodLabel(details.method)}.`,
        push: ['ingreso', 'gasto', 'retiro'].includes(String(details.kind)),
      }
    }
    case 'cash_transfer':
      return { title: 'Transferencia de caja', body: `${amount || 'Transferencia'}${details.reason ? ` · ${details.reason}` : ''}.`, push: false }
    case 'cash_reconciled': {
      const cash = moneyLabel(details.cashBalance)
      const transfer = moneyLabel(details.transferBalance)
      const differences = (Number(details.countedCash || 0) - Number(details.cashBalance || 0)) + (Number(details.countedTransfer || 0) - Number(details.transferBalance || 0))
      const suffix = differences ? ` · Diferencia ${differences > 0 ? '+' : ''}${moneyLabel(differences)}` : ' · Sin diferencias'
      return { title: 'Caja cuadrada', body: `Caja cuadrada${details.actorName ? ` por ${details.actorName}` : ''} · Efectivo ${cash || '$0.00'} · Transferencia ${transfer || '$0.00'}${suffix}.`, push: true }
    }
    case 'user_saved':
      return { title: 'Equipo actualizado', body: `${details.name || 'Una cuenta'} fue ${details.reason || 'actualizada'}.`, push: false }
    case 'password_changed':
      return { title: 'Seguridad de cuenta', body: 'Se cambió la contraseña de una cuenta.', push: false }
    case 'password_reset':
      return { title: 'Seguridad de cuenta', body: 'El administrador generó una nueva contraseña temporal.', push: false }
    case 'supply_saved':
      return { title: 'Insumos actualizados', body: `${details.name || 'Un insumo'} fue actualizado en el catálogo.`, push: false }
    case 'supply_movement':
      return { title: 'Movimiento de insumo', body: `${details.name || 'Un insumo'} · ${details.reason || 'Entrada, consumo o ajuste'}.`, push: false }
    case 'supply_purchase_created':
      return {
        title: 'Compra de insumo',
        body: `${details.name || 'Un insumo'} · ${amount || 'Compra'} · ${details.paid ? 'Pagada' : 'Pendiente'}${details.received ? ' · Recibida' : ''}.`,
        push: false,
      }
    case 'supply_purchase_paid':
      return { title: 'Insumo pagado', body: `${details.name || 'Una compra'} se marcó como pagada. La caja no cambia.`, push: false }
    case 'supply_purchase_pending':
      return { title: 'Pago de insumo revertido', body: `${details.name || 'Una compra'} volvió a quedar pendiente.`, push: false }
    case 'supply_purchase_received':
      return { title: 'Insumo recibido', body: `${details.name || 'Una compra'} se marcó como recibida y actualizó el stock.`, push: false }
    default:
      return null
  }
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers })
  if (request.method !== 'POST') return reply({ error: 'Método no permitido' }, 405)
  try {
    const url = Deno.env.get('SUPABASE_URL')!
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } })
    const body = await request.json()

    if (body.action === 'dispatch_pickup_ready') {
      if (!uuid(body.noticeId)) return reply({ error: 'Aviso inválido.' }, 400)
      const { data: orderId, error } = await admin.rpc('claim_pickup_ready_notice', { p_notice: body.noticeId })
      if (error) throw error
      return reply(orderId ? { ok: true, ...await sendPickupNotice(admin, orderId, 'ready') } : { ok: true, sent: 0 })
    }

    if (body.action === 'subscribe_pickup') {
      const { endpoint, keys } = body.subscription ?? {}
      if (!uuid(body.token) || typeof endpoint !== 'string' || endpoint.length > 2048 || !allowedEndpoint(endpoint)
        || typeof keys?.p256dh !== 'string' || !/^[A-Za-z0-9_-]{87}=?$/.test(keys.p256dh)
        || typeof keys?.auth !== 'string' || !/^[A-Za-z0-9_-]{22}(?:==)?$/.test(keys.auth)) {
        return reply({ error: 'No se pudo registrar el dispositivo.' }, 400)
      }
      const { data, error } = await admin.rpc('register_pickup_push', {
        p_token: body.token, p_endpoint: endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth,
      })
      if (error) throw error
      if (!data) return reply({ error: 'El enlace no admite nuevos avisos.' }, 409)
      return reply({ ok: true })
    }

    const bearer = request.headers.get('Authorization')
    if (!bearer?.startsWith('Bearer ')) return reply({ error: 'Inicia sesión para continuar' }, 401)
    const { data: { user }, error: authError } = await admin.auth.getUser(bearer.slice(7))
    if (authError || !user) return reply({ error: 'Sesión inválida' }, 401)
    const { data: profile } = await admin.from('profiles').select('active,role,name').eq('id', user.id).single()
    if (!profile?.active) return reply({ error: 'Tu cuenta está desactivada' }, 403)
    if (['ready_pickup', 'resend_pickup', 'resolve_pickup'].includes(body.action)) {
      const caller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY') || request.headers.get('apikey')!, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: bearer } },
      })
      if (body.action === 'resolve_pickup') {
        if (!uuid(body.requestId) || typeof body.accept !== 'boolean' || !Number.isInteger(body.minutes)) {
          return reply({ error: 'La solicitud de cambio no es válida.' }, 400)
        }
        const { error } = await caller.rpc('resolve_pickup_addition', { p_request: body.requestId, p_accept: body.accept, p_extra_minutes: body.minutes })
        if (error) return reply({ error: error.message }, 409)
        const { data: addition } = await admin.from('pickup_additions').select('order_id').eq('id', body.requestId).maybeSingle()
        if (addition) await queuePickupNotice(admin, addition.order_id, body.accept ? 'accepted' : 'rejected')
        return reply({ ok: true })
      }
      if (!uuid(body.orderId)) return reply({ error: 'No se encontró el pedido.' }, 400)
      if (body.action === 'ready_pickup') {
        if (!Number.isInteger(body.version)) return reply({ error: 'No se pudo comprobar el estado del pedido.' }, 400)
        const { error } = await caller.rpc('kitchen_advance_order', { p_id: body.orderId, p_version: body.version })
        if (error) return reply({ error: error.message }, 409)
        await queuePickupNotice(admin, body.orderId, 'ready')
        return reply({ ok: true })
      }
      const { error } = await caller.rpc('resend_pickup_ready', { p_order_id: body.orderId })
      if (error) return reply({ error: error.message }, 409)
      return reply({ ok: true, ...await sendPickupNotice(admin, body.orderId, 'reminder') })
    }

    if (body.action === 'subscribe') {
      const subscription = body.subscription
      const endpoint = subscription?.endpoint
      const p256dh = subscription?.keys?.p256dh
      const auth = subscription?.keys?.auth
      if (typeof endpoint !== 'string' || !allowedEndpoint(endpoint) || typeof p256dh !== 'string' || p256dh.length < 80 || typeof auth !== 'string' || auth.length < 20)
        return reply({ error: 'Suscripción de notificaciones inválida' }, 400)
      const { error } = await admin.from('push_subscriptions').upsert({ user_id: user.id, endpoint, p256dh, auth, notification_preferences: normalizePreferences(body.preferences), updated_at: new Date().toISOString() }, { onConflict: 'endpoint' })
      if (error) throw error
      return reply({ ok: true })
    }

    if (body.action === 'update_preferences') {
      const endpoint = body.endpoint
      if (typeof endpoint !== 'string' || !allowedEndpoint(endpoint)) return reply({ error: 'Dirección de notificaciones inválida' }, 400)
      const { data: subscription, error } = await admin.from('push_subscriptions').update({ notification_preferences: normalizePreferences(body.preferences), updated_at: new Date().toISOString() }).eq('user_id', user.id).eq('endpoint', endpoint).select('id').maybeSingle()
      if (error) throw error
      if (!subscription) return reply({ error: 'No se encontró la suscripción de este dispositivo.' }, 404)
      return reply({ ok: true })
    }

    if (body.action === 'subscription_status') {
      const endpoint = body.endpoint
      if (typeof endpoint !== 'string' || !allowedEndpoint(endpoint)) return reply({ error: 'Dirección de notificaciones inválida' }, 400)
      const { data: subscription, error } = await admin.from('push_subscriptions').select('id,notification_preferences').eq('user_id', user.id).eq('endpoint', endpoint).maybeSingle()
      if (error) throw error
      return reply({ ok: true, registered: Boolean(subscription), preferences: normalizePreferences(subscription?.notification_preferences) })
    }

    if (body.action === 'unsubscribe') {
      if (typeof body.endpoint !== 'string' || !allowedEndpoint(body.endpoint)) return reply({ error: 'Dirección de notificaciones inválida' }, 400)
      const { error } = await admin.from('push_subscriptions').delete().eq('user_id', user.id).eq('endpoint', body.endpoint)
      if (error) throw error
      return reply({ ok: true })
    }

    if (body.action === 'notify_new_order' || body.action === 'notify_activity') {
      if (profile.role === 'visualizador') return reply({ error: 'No tienes permiso para crear pedidos' }, 403)
      const event = String(body.action === 'notify_new_order' ? 'order_created' : body.event)
      const details: Details = body.details && typeof body.details === 'object' ? body.details : {}
      if (event === 'cash_reconciled') {
        if (!['superadmin', 'administrador'].includes(String(profile.role))) return reply({ error: 'Solo administración puede cuadrar la caja' }, 403)
        if (typeof details.reconciliationId !== 'string') return reply({ error: 'Falta el registro de cuadre' }, 400)
        const { data: reconciliation } = await admin.from('cash_reconciliations').select('id,cash_balance,transfer_balance,counted_cash,counted_transfer').eq('id', details.reconciliationId).eq('reconciled_by', user.id).maybeSingle()
        if (!reconciliation) return reply({ error: 'El cuadre no existe o no corresponde a tu cuenta' }, 403)
        details.cashBalance = Number(reconciliation.cash_balance)
        details.transferBalance = Number(reconciliation.transfer_balance)
        details.countedCash = Number(reconciliation.counted_cash)
        details.countedTransfer = Number(reconciliation.counted_transfer)
        details.actorName = String(profile.name || '')
      }
      if (details.orderId && ['order_created', 'order_updated', 'order_paid', 'split_payment'].includes(event)) {
        const { data: order } = await admin.from('orders').select('number,customer,takeaway,items').eq('id', details.orderId).maybeSingle()
        if (order) {
          details.orderNumber ??= Number(order.number)
          details.customer ??= String(order.customer || '')
          const items = Array.isArray(order.items) ? order.items as { name?: string; quantity?: number; takeaway_quantity?: number; business?: string; is_drink?: boolean }[] : []
          if (typeof details.takeaway !== 'boolean') {
            details.takeaway = Boolean(order.takeaway) || items.some(item => Number(item.takeaway_quantity || 0) > 0)
          }
          details.items = items.reduce((sum, item) => sum + Number(item.quantity || 0), 0)
          details.itemsSummary = items.map(item => `${Number(item.quantity || 0)} × ${String(item.name || 'Producto')}`).join(', ')
        }
      }
      const notice = buildNotice(event, details)
      if (!notice) return reply({ error: 'Tipo de aviso inválido' }, 400)

      // Toda la actividad queda en el centro de notificaciones de la app.
      const { error: insertError } = await admin.from('notifications').insert({
          event,
          title: notice.title,
          body: notice.body,
          order_id: typeof details.orderId === 'string' ? details.orderId : null,
          actor: user.id,
          actor_name: profile.name || details.actorName || null,
        })
      if (insertError) console.error('No se pudo guardar la notificación interna', insertError)
      const notified = !insertError


      const publicKey = Deno.env.get('PALATTO_VAPID_PUBLIC_KEY')
      const privateKey = Deno.env.get('PALATTO_VAPID_PRIVATE_KEY')
      const subject = Deno.env.get('PALATTO_VAPID_SUBJECT') || 'mailto:admin@palatto.app'
      if (!publicKey || !privateKey) return reply({ ok: true, notified, sent: 0, reason: 'push_not_configured' })
      // Every active account should receive activity notifications, including
      // the account that performed the action. A user may have several devices.
      const recipientsQuery = admin.from('profiles').select('id').eq('active', true)
      const { data: recipients, error: recipientsError } = await recipientsQuery
      if (recipientsError) throw recipientsError
      if (!recipients?.length) {
        console.warn('Palatto push skipped: no active recipients', { event })
        return reply({ ok: true, notified, sent: 0, attempted: 0, reason: 'no_recipients' })
      }
      const { data: subscriptions, error: subscriptionsError } = await admin.from('push_subscriptions').select('id,endpoint,p256dh,auth,notification_preferences').in('user_id', recipients.map(person => person.id))
      if (subscriptionsError) throw subscriptionsError
      const eligibleSubscriptions = (subscriptions || []).filter(subscription => normalizePreferences(subscription.notification_preferences)[event] !== false)
      if (!subscriptions?.length) {
        console.warn('Palatto push skipped: recipients have no registered subscriptions', { event, recipientCount: recipients.length })
        return reply({ ok: true, notified, sent: 0, attempted: 0, reason: 'no_subscriptions' })
      }
      if (!eligibleSubscriptions.length) return reply({ ok: true, notified, sent: 0, attempted: 0, reason: 'preferences_disabled' })
      try { webpush.setVapidDetails(subject, publicKey, privateKey) }
      catch { return reply({ ok: true, notified, sent: 0, reason: 'invalid_vapid' }) }
      const failureStatuses: number[] = []
      const results = await Promise.all(eligibleSubscriptions.map(async subscription => {
        if (!allowedEndpoint(subscription.endpoint)) return false
        try {
          await webpush.sendNotification({ endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
            JSON.stringify({ title: notice.title, body: notice.body, url: '/', orderId: typeof details.orderId === 'string' ? details.orderId : null, kind: event }),
            { TTL: 300, urgency: 'high', timeout: 10000 })
          return true
        } catch (error) {
          const status = Number((error as { statusCode?: number }).statusCode || 0)
          failureStatuses.push(status)
          if (status === 404 || status === 410) await admin.from('push_subscriptions').delete().eq('id', subscription.id)
          return false
        }
      }))
      const sent = results.filter(Boolean).length
      if (!sent) console.warn('Palatto push delivery failed', { attempted: eligibleSubscriptions.length, statuses: failureStatuses })
      return reply({ ok: true, notified, sent, attempted: eligibleSubscriptions.length, ...(sent ? {} : { reason: 'delivery_failed', statuses: failureStatuses }) })
    }

    return reply({ error: 'Acción desconocida' }, 400)
  } catch (error) { return reply({ error: error instanceof Error ? error.message : 'No se pudo actualizar la notificación' }, 400) }
})
