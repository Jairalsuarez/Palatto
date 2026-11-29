import { useEffect, useMemo, useState } from 'react'
import { Check, Download, Image as ImageIcon, Plus, Receipt } from 'lucide-react'
import { Modal } from './Modal'
import { receiptName } from './lib/receipts'
import type { ReceiptPhoto } from './lib/receipts'
import type { FormEvent } from 'react'
import type { Restaurant } from './lib/useRestaurant'
import { canWrite, cents, displayNumber, displayNumericText, money } from './lib/domain'
import { useInventory } from './lib/inventory'
import type { Supply, SupplyPurchaseInput } from './lib/inventory'

function AddSupplyExpense({ app, supplies, onSave, close }: { app: Restaurant; supplies: Supply[]; onSave: (input: SupplyPurchaseInput) => Promise<boolean>; close: () => void }) {
  const [name, setName] = useState('')
  const [amount, setAmount] = useState('')
  const [paid, setPaid] = useState(false)
  const [method, setMethod] = useState<'efectivo' | 'transferencia'>('efectivo')
  const [receipt, setReceipt] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const value = cents(amount)
  const supply = supplies.find(item => item.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase() && item.active)
  return <Modal title="Agregar insumo" close={close}>
    <form className="form-stack" onSubmit={async (event: FormEvent) => {
      event.preventDefault()
      if (value <= 0 || !name.trim()) return
      if (await onSave({ supply_id: supply?.id || '', supply_name: name.trim(), quantity: 1, unit_cost: value, supplier: '', paid, payment_method: paid ? method : null, received: false, receipt })) close()
    }}>
      <label>Título<input autoFocus required maxLength={120} list="supply-name-options" value={name} onChange={event => setName(event.target.value)} placeholder="Ej. Papa"/></label>
      <datalist id="supply-name-options">{supplies.filter(item => item.active).map(item => <option key={item.id} value={item.name}/>)}</datalist>
      <label>Valor ($)<input required type="number" inputMode="decimal" min="0.01" step="0.01" value={amount} onChange={event => setAmount(event.target.value)} placeholder="0.00"/></label>
      {paid && <label>Se pagó con<select value={method} onChange={event => setMethod(event.target.value as 'efectivo' | 'transferencia')}><option value="efectivo">Efectivo</option><option value="transferencia">Transferencia</option></select></label>}
      <label className={receipt ? 'upload-box done' : 'upload-box'}>
        {receipt ? <><Check size={20}/><strong>Factura lista</strong><span>Toca para cambiarla</span></> : <><Receipt size={20}/><strong>Subir factura</strong><span>Opcional · foto o archivo</span></>}
        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={uploading} aria-label="Factura de la compra"
          onChange={async event => {
            const file = event.target.files?.[0]
            if (!file) return
            setUploading(true)
            try { setReceipt(await app.upload(file)) }
            catch (error) { app.setError(error instanceof Error ? error.message : 'No se pudo subir la factura.') }
            finally { setUploading(false) }
          }}/>
      </label>
      {uploading && <p className="tiny center">Subiendo la foto de la factura…</p>}
      <label className="check-row"><input type="checkbox" checked={paid} onChange={event => setPaid(event.target.checked)}/>Ya está pagado</label>
      <button className="btn btn-primary btn-block" disabled={!name.trim() || value <= 0 || uploading}>Guardar insumo<Check size={18}/></button>
    </form>
  </Modal>
}

export function Inventory({ app, openPhoto }: { app: Restaurant; openPhoto: (photo: ReceiptPhoto) => void }) {
  const inventory = useInventory(app.profile, app.role)
  const [adding, setAdding] = useState(false)
  const [paymentMethod, setPaymentMethod] = useState<Record<string, 'efectivo' | 'transferencia'>>({})
  const [confirmPending, setConfirmPending] = useState<string | null>(null)
  const canEdit = canWrite(app.role)
  const supplyById = useMemo(() => new Map(inventory.supplies.map(supply => [supply.id, supply])), [inventory.supplies])
  const paid = inventory.purchases.filter(item => item.paid)
  const pending = inventory.purchases.filter(item => !item.paid)
  const paidTotal = paid.reduce((sum, item) => sum + item.total_amount, 0)
  const pendingTotal = pending.reduce((sum, item) => sum + item.total_amount, 0)
  const paidBySupply = paid.reduce((totals, item) => totals.set(item.supply_id, (totals.get(item.supply_id) || 0) + item.total_amount), new Map<string, number>())

  const { prefetchReceipts } = app
  useEffect(() => {
    const paths = inventory.purchases.map(item => item.receipt).filter((value): value is string => Boolean(value)).slice(0, 12)
    if (paths.length) void prefetchReceipts(paths)
  }, [inventory.purchases, prefetchReceipts])

  return <>
    <div className="page-heading"><div><h1>Insumos</h1><p>Registra cada compra y marca si ya la pagaste. Los insumos no descuentan la caja: si sale dinero, regístralo como gasto o retiro.</p></div>{canEdit && <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus size={18}/>Agregar insumo</button>}</div>
    {inventory.error && <div className="alert alert-error" role="alert">{inventory.error}</div>}
    {inventory.notice && <div className="alert alert-success" role="status">{inventory.notice}</div>}
    {inventory.loading ? <p className="page-loading" role="status">Cargando insumos…</p> : <>
    <div className="inventory-summary simple">
      <div className="inventory-stat"><div><small>Pagado</small><strong>{money(paidTotal)}</strong></div></div>
      <div className="inventory-stat"><div><small>Pendiente</small><strong>{money(pendingTotal)}</strong></div></div>
      <div className="inventory-stat"><div><small>Compras</small><strong>{displayNumber(inventory.purchases.length)}</strong></div></div>
    </div>
    <section className="simple-supply-list" aria-label="Lista de insumos">
      {!inventory.purchases.length ? <div className="empty"><h3>Aún no hay insumos</h3><p>Agrega uno con su nombre y valor.</p></div> : inventory.purchases.map(item => {
        const name = supplyById.get(item.supply_id)?.name || 'Insumo'
        const fileName = item.receipt ? receiptName(item.receipt, `factura-${name}`) : ''
        return <article className="simple-supply-row" key={item.id}>
          <div className="simple-supply-info"><strong>{name}</strong><small>{displayNumericText(new Date(item.created_at).toLocaleDateString('es-EC', { day: 'numeric', month: 'short', year: 'numeric' }))}</small></div>
          <strong className="simple-supply-amount">{money(item.total_amount)}</strong>
          {item.receipt && <div className="movement-receipt-group">
            <button type="button" className="movement-receipt" onClick={() => openPhoto({
              path: item.receipt!,
              title: `Factura · ${name}`,
              subtitle: `Insumo · ${money(item.total_amount)}`,
              name: fileName,
            })} aria-label={`Ver factura de ${name}`}><ImageIcon size={14}/>Factura</button>
            <button type="button" className="movement-receipt is-download" onClick={() => void app.downloadReceipt(item.receipt!, fileName)} aria-label={`Descargar factura de ${name}`} title="Descargar foto"><Download size={14}/></button>
          </div>}
          <div className="simple-supply-status"><span className={item.paid ? 'purchase-paid' : 'purchase-pending'}>{item.paid ? 'Pagado' : 'Pendiente'}</span>
            {canEdit && (item.paid
              ? <button className="app-switch is-on" type="button" disabled={inventory.busy} role="switch" aria-checked="true" aria-label={`Cambiar ${name} a pendiente`} onClick={() => setConfirmPending(item.id)}><span/></button>
              : <div className="pending-actions"><select aria-label={`Medio de pago de ${name}`} value={paymentMethod[item.id] || 'efectivo'} onChange={event => setPaymentMethod(current => ({ ...current, [item.id]: event.target.value as 'efectivo' | 'transferencia' }))}><option value="efectivo">Efectivo</option><option value="transferencia">Transferencia</option></select><button className="app-switch" type="button" disabled={inventory.busy} role="switch" aria-checked="false" aria-label={`Marcar ${name} como pagado`} onClick={() => void inventory.updatePurchase(item.id, 'paid', paymentMethod[item.id] || 'efectivo')}><span/></button></div>
            )}
          </div>
        </article>
      })}
    </section>
    {paidBySupply.size > 0 && <section className="simple-spend-breakdown"><h2>Gastado por insumo</h2>{[...paidBySupply.entries()].sort((a,b)=>b[1]-a[1]).map(([id,total])=><div key={id}><span>{supplyById.get(id)?.name || 'Insumo'}</span><strong>{money(total)}</strong></div>)}</section>}
    </>}
    {adding && <AddSupplyExpense app={app} supplies={inventory.supplies} onSave={inventory.registerPurchase} close={() => setAdding(false)}/>}
    {confirmPending && <Modal title="¿Cambiar a pendiente?" close={() => setConfirmPending(null)}><div className="form-stack"><p>La compra volverá a quedar pendiente. La caja no cambia porque los insumos no generan movimientos automáticos. ¿Estás de acuerdo?</p><div className="form-actions"><button className="btn btn-ghost" onClick={() => setConfirmPending(null)}>Cancelar</button><button className="btn btn-primary" disabled={inventory.busy} onClick={async () => { const ok = await inventory.updatePurchase(confirmPending, 'unpaid'); if (ok) setConfirmPending(null) }}><Check size={17}/>Sí, dejar pendiente</button></div></div></Modal>}
  </>
}
