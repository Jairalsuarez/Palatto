import type { Method } from './lib/domain'
import { PichinchaMark } from './PichinchaMark'

export function PaymentMethodIcon({ method }: { method: Method }) {
  return <span className={`payment-mark ${method === 'efectivo' ? 'cash-mark' : ''}`.trim()} aria-hidden="true">
    {method === 'efectivo' ? <>
        {/* Bootstrap Icons · MIT, see bootstrap-icons.LICENSE.txt */}
        <svg viewBox="0 0 16 16" fill="currentColor" focusable="false">
          <path d="M1 3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1zm7 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4"/>
          <path d="M0 5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H1a1 1 0 0 1-1-1zm3 0a2 2 0 0 1-2 2v4a2 2 0 0 1 2 2h10a2 2 0 0 1 2-2V7a2 2 0 0 1-2-2z"/>
        </svg>
      </> : <PichinchaMark/>}
  </span>
}

export function PaymentMethodTag({ method, label = true, className = '' }: { method: Method; label?: boolean; className?: string }) {
  return <span className={`method-tag ${method} ${className}`.trim()}>
    <PaymentMethodIcon method={method}/>
    {label && <span>{method === 'efectivo' ? 'Efectivo' : 'Banco Pichincha'}</span>}
  </span>
}
