import { useState } from 'react'
import { Gift } from 'lucide-react'
import { supabase } from './lib/supabase'
import { WhatsAppIcon } from './WhatsAppIcon'
import { couponWhatsAppUrl } from './authorContact'

type Coupon = { code: string; expiresAt: string; redeemed: boolean }
const activationStorage = 'jair:holiday-coupon-activation'
const validity = new Intl.DateTimeFormat('es-EC', { dateStyle: 'long', timeZone: 'America/Guayaquil' })

export function ChristmasOffer() {
  const [coupon, setCoupon] = useState<Coupon>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const expired = coupon && Date.parse(coupon.expiresAt) <= Date.now()

  async function activate() {
    if (!supabase || busy) return
    setBusy(true)
    setError('')
    try {
      let key = localStorage.getItem(activationStorage)
      if (!key) {
        key = crypto.randomUUID()
        localStorage.setItem(activationStorage, key)
      }
      const result = await supabase.rpc('activate_jair_holiday_coupon', { p_activation_key: key })
      if (result.error || !result.data) throw new Error('No pude abrir el cupón. Vuelve a intentarlo.')
      setCoupon(result.data as Coupon)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'No pude abrir el cupón.')
    } finally { setBusy(false) }
  }

  return <section className="jair-wrap jair-section" aria-labelledby="jair-christmas-title">
    <div className="jair-ticket" data-jair-reveal>
      <div className="jair-ticket-main">
        <p className="jair-kicker"><Gift size={19} aria-hidden="true"/>Vale navideño</p>
        <h2 id="jair-christmas-title">Una oferta para tu próximo proyecto</h2>
        <p>Activa tu cupón y mándamelo por WhatsApp. Cuéntame qué necesitas y te preparo una propuesta con la oferta aplicada.</p>
        <ul className="jair-ticket-terms">
          <li>Válido durante 15 días desde que lo activas.</li>
          <li>Un solo uso por persona y por proyecto.</li>
          <li>No se puede combinar con otros cupones.</li>
        </ul>
      </div>
      <div className="jair-ticket-stub">
        {!coupon ? <button type="button" className="jair-action jair-primary" disabled={busy} onClick={() => void activate()}><Gift size={18} aria-hidden="true"/>{busy ? 'Activando…' : 'Activar mi cupón'}</button> : <>
          <small>Tu código único</small>
          <code>{coupon.code}</code>
          <p role="status">{coupon.redeemed ? 'Cupón canjeado' : expired ? 'Cupón vencido' : 'Vence el ' + validity.format(new Date(coupon.expiresAt))}</p>
          {!coupon.redeemed && !expired && <a className="jair-action jair-secondary" href={couponWhatsAppUrl(coupon.code)}><WhatsAppIcon size={18} aria-hidden={true}/>Enviar a Jair</a>}
        </>}
        {error && <p role="alert">{error}</p>}
      </div>
    </div>
  </section>
}

export function CouponRedemption() {
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  return <section className="jair-wrap jair-section">
    <h2>Registrar un canje</h2>
    <p>Confirma el correo del cliente y usa la misma referencia que figura en la propuesta del proyecto.</p>
    <form className="form-stack jair-redeem-form" onSubmit={async event => {
      event.preventDefault()
      if (!supabase || busy) return
      const form = new FormData(event.currentTarget)
      setBusy(true)
      setStatus('')
      try {
        const { error } = await supabase.rpc('redeem_jair_holiday_coupon', {
          p_code: form.get('code'), p_customer: form.get('customer'), p_project: form.get('project'),
        })
        setStatus(error?.message ?? 'Cupón canjeado correctamente.')
      } catch { setStatus('No se pudo registrar el canje.') }
      finally { setBusy(false) }
    }}>
      <label>Código<input name="code" autoComplete="off" required maxLength={24}/></label>
      <label>Correo del cliente<input name="customer" type="email" required maxLength={254}/></label>
      <label>Referencia del proyecto<input name="project" required minLength={3} maxLength={80}/></label>
      <button className="jair-action jair-primary" disabled={busy}>{busy ? 'Registrando…' : 'Canjear cupón'}</button>
      {status && <p role="status">{status}</p>}
    </form>
  </section>
}
