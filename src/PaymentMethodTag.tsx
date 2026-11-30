import type { Method } from './lib/domain'
import { PichinchaMark } from './PichinchaMark'
import cashIcon from './cash-icon.png'

export function PaymentMethodIcon({ method }: { method: Method }) {
  return <span className={`payment-mark ${method === 'efectivo' ? 'cash-mark' : ''}`.trim()} aria-hidden="true">
    {method === 'efectivo' ? <img src={cashIcon} alt=""/> : <PichinchaMark/>}
  </span>
}

export function PaymentMethodTag({ method, label = true, className = '' }: { method: Method; label?: boolean; className?: string }) {
  return <span className={`method-tag ${method} ${className}`.trim()}>
    <PaymentMethodIcon method={method}/>
    {label && <span>{method === 'efectivo' ? 'Efectivo' : 'Banco Pichincha'}</span>}
  </span>
}
