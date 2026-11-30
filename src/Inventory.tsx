import { useEffect, useMemo, useState } from 'react'
import { Check, Download, Image as ImageIcon, Pencil, Plus, Receipt } from 'lucide-react'
import { Modal } from './Modal'
import { receiptName } from './lib/receipts'
import type { ReceiptPhoto } from './lib/receipts'
import type { FormEvent } from 'react'
import type { Restaurant } from './lib/useRestaurant'
import { canWrite, cents, displayNumber, displayNumericText, money } from './lib/domain'
import type { useInventory } from './lib/inventory'
import type { Supply, SupplyPurchaseInput } from './lib/inventory'

function AddSupplyExpense({ app, supplies, onSave, close, saving }: { app: Restaurant; supplies: Supply[]; saving: boolean; onSave: (input: SupplyPurchaseInput) => Promise<boolean>; close: () => void }) {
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
      if (saving || uploading || value <= 0 || !name.trim()) return
      if (await onSave({ supply_id: supply?.id || '', supply_name: name.trim(), quantity: 1, unit_cost: value, supplier: '', paid, payment_method: paid ? method : null, received: false, receipt })) close()
    }}>
      <label>Insumo<input autoFocus required maxLength={120} list="supply-name-options" value={name} onChange={event => setName(event.target.value)} placeholder="Ej. Papa"/></label>
      <datalist id="supply-name-options">{supplies.filter(item => item.active).map(item => <option key={item.id} value={item.name}/>)}</datalist>
      <label>Valor ($)<input required type="number" inputMode="decimal" min="0.01" step="0.01" value={amount} onChange={event => setAmount(event.target.value)} placeholder="0.00"/></label>
      {paid && <label>Se pagó con<select value={method} onChange={event => setMethod(event.target.value as 'efectivo' | 'transferencia')}><option value="efectivo">💵 Efectivo</option><option value="transferencia">Banco Pichincha · Transferencia</option></select></label>}
      <label className={receipt ? 'upload-box done' : 'upload-box'}>
        {receipt ? <><Check size={20}/><strong>Factura cargada</strong><span>Toca para cambiarla</span></> : <><Receipt size={20}/><strong>Subir factura</strong><span>Opcional · foto o archivo</span></>}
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
      <button className="btn btn-primary btn-block" disabled={saving || !name.trim() || value <= 0 || uploading}>{saving ? 'Guardando…' : 'Guardar insumo'}<Check size={18}/></button>
    </form>
  </Modal>
}

export function Inventory({ app, inventory, openPhoto }: {
  app: Restaurant
  inventory: ReturnType<typeof useInventory>
  openPhoto: (photo: ReceiptPhoto) => void
}) {
  const [filter, setFilter] = useState<'todos' | 'pendientes' | 'pagados'>('todos')
  const [limit, setLimit] = useState(30)
  const [adding, setAdding] = useState(false)
  const [paymentMethod, setPaymentMethod] = useState<Record<string, 'efectivo' | 'transferencia'>>({})
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [confirmMerge, setConfirmMerge] = useState(false)
  const [confirmPending, setConfirmPending] = useState<string | null>(null)
  const canEdit = canWrite(app.role)
  const supplyById = useMemo(() => new Map(inventory.supplies.map(supply => [supply.id, supply])), [inventory.supplies])
  const renamedSupply = renaming ? supplyById.get(renaming.id) : undefined
  const duplicate = renaming && inventory.supplies.find(supply =>
    supply.id !== renaming.id && supply.name.toLocaleLowerCase() === renaming.name.trim().toLocaleLowerCase(),
  )
  const canMerge = Boolean(duplicate && renamedSupply && duplicate.unit === renamedSupply.unit && inventory.source === 'supabase')
  const paid = inventory.purchases.filter(item => item.paid)
  const pending = inventory.purchases.filter(item => !item.paid)
  const paidTotal = paid.reduce((sum, item) => sum + item.total_amount, 0)
  const pendingTotal = pending.reduce((sum, item) => sum + item.total_amount, 0)
  const paidBySupply = paid.reduce((totals, item) => totals.set(item.supply_id, (totals.get(item.supply_id) || 0) + item.total_amount), new Map<string, number>())

  const visible = filter === 'pendientes' ? pending : filter === 'pagados' ? paid : inventory.purchases

  const { prefetchReceipts } = app
  useEffect(() => {
    const paths = inventory.purchases.map(item => item.receipt).filter((value): value is string => Boolean(value)).slice(0, 12)
    if (paths.length) void prefetchReceipts(paths)
  }, [inventory.purchases, prefetchReceipts])

  return <div className="inventory-purchases">
    <div className="page-heading"><div><h1>Insumos</h1></div>{canEdit && <button className="btn btn-primary" disabled={inventory.loading || inventory.busy} onClick={() => setAdding(true)}><Plus size={18}/>Agregar insumo</button>}</div>
    {inventory.error && <div className="alert alert-error" role="alert">{inventory.error}</div>}
    {inventory.notice && <div className="alert alert-success" role="status">{inventory.notice}</div>}
    {inventory.loading ? <p className="page-loading" role="status">Cargando insumos…</p> : <>
    <div className="inventory-summary simple">
      <div className="inventory-stat"><div><small>Pagado</small><strong>{money(paidTotal)}</strong></div></div>
      <div className="inventory-stat"><div><small>Pendiente</small><strong>{money(pendingTotal)}</strong></div></div>
      <div className="inventory-stat"><div><small>Compras</small><strong>{displayNumber(inventory.purchases.length)}</strong></div></div>
    </div>
    <div className="segmented inventory-filters" role="group" aria-label="Estado de las compras">
      {([['todos', 'Todas'], ['pendientes', 'Pendientes'], ['pagados', 'Pagadas']] as const).map(([key, label]) =>
        <button type="button" key={key} className={filter === key ? 'active' : ''} aria-pressed={filter === key} onClick={() => { setFilter(key); setLimit(30) }}>{label}</button>
      )}
    </div>
    <section className="simple-supply-list" aria-label="Lista de insumos">
      {!visible.length ? inventory.error ? null : <div className="empty"><h3>{filter === 'todos' ? 'Aún no hay compras' : filter === 'pendientes' ? 'Sin compras pendientes' : 'Sin compras pagadas'}</h3></div> : visible.slice(0, limit).map(item => {
        const supply = supplyById.get(item.supply_id)
        const name = supply?.name || 'Insumo'
        const fileName = item.receipt ? receiptName(item.receipt, `factura-${name}`) : ''
        return <article className="simple-supply-row" key={item.id}>
          <div className="simple-supply-info">
            <div className="inventory-supply-name"><strong>{name}</strong>
              {canEdit && supply && <button className="icon-button" type="button" aria-label={`Editar nombre de ${name}`} disabled={inventory.busy}
                onClick={() => { inventory.setError(''); setConfirmMerge(false); setRenaming({ id: supply.id, name: supply.name }) }}>
                <Pencil size={15} aria-hidden="true"/>
              </button>}
            </div>
            <small>{displayNumericText(new Date(item.created_at).toLocaleDateString('es-EC', { day: 'numeric', month: 'short', year: 'numeric' }))}</small></div>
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
              : <div className="pending-actions"><select aria-label={`Medio de pago de ${name}`} value={paymentMethod[item.id] || 'efectivo'} onChange={event => setPaymentMethod(current => ({ ...current, [item.id]: event.target.value as 'efectivo' | 'transferencia' }))}><option value="efectivo">💵 Efectivo</option><option value="transferencia">Banco Pichincha · Transferencia</option></select><button className="app-switch" type="button" disabled={inventory.busy} role="switch" aria-checked="false" aria-label={`Marcar ${name} como pagado`} onClick={() => void inventory.updatePurchase(item.id, 'paid', paymentMethod[item.id] || 'efectivo')}><span/></button></div>
            )}
          </div>
        </article>
      })}
    </section>
    {visible.length > limit && <button type="button" className="btn btn-ghost" onClick={() => setLimit(count => count + 30)}>Ver más compras</button>}
    {paidBySupply.size > 0 && <details className="simple-spend-breakdown"><summary>Total pagado por insumo</summary>{[...paidBySupply.entries()].sort((a,b)=>b[1]-a[1]).map(([id,total])=><div key={id}><span>{supplyById.get(id)?.name || 'Insumo'}</span><strong>{money(total)}</strong></div>)}</details>}
    </>}
    {adding && <AddSupplyExpense app={app} supplies={inventory.supplies} saving={inventory.busy} onSave={inventory.registerPurchase} close={() => setAdding(false)}/>}
    {renaming && renamedSupply && <Modal title="Editar nombre del insumo" close={() => { if (!inventory.busy) setRenaming(null) }}>
      {confirmMerge && duplicate ? <div className="form-stack">
        <p>¿Unir <strong>{renamedSupply.name}</strong> con <strong>{duplicate.name}</strong>?</p>
        <p>Las compras y el stock quedarán juntos bajo «{duplicate.name}».</p>
        {inventory.error && <p className="alert alert-error" role="alert">{inventory.error}</p>}
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" disabled={inventory.busy} onClick={() => setConfirmMerge(false)}>Cancelar</button>
          <button type="button" className="btn btn-primary" disabled={inventory.busy} onClick={async () => {
            if (await inventory.mergeSupplies(renaming.id, duplicate.id)) setRenaming(null)
          }}>{inventory.busy ? 'Uniendo…' : 'Sí, unir insumos'}</button>
        </div>
      </div> : <form className="form-stack" onSubmit={async event => {
        event.preventDefault()
        const name = renaming.name.trim()
        if (inventory.busy || name.length < 2 || name === renamedSupply.name) return
        if (duplicate) { if (canMerge) setConfirmMerge(true); return }
        const { category, unit, min_stock, cost_per_unit, active } = renamedSupply
        if (await inventory.saveSupply({ name, category, unit, min_stock, cost_per_unit, active }, renamedSupply.id)) setRenaming(null)
      }}>
        <label>Nombre<input autoFocus required minLength={2} maxLength={120} value={renaming.name} onChange={event => setRenaming({ ...renaming, name: event.target.value })}/></label>
        {inventory.error && <p className="alert alert-error" role="alert">{inventory.error}</p>}
        {duplicate && <p className="muted">Ya existe «{duplicate.name}». {canMerge ? 'Puedes unir ambos insumos.' : 'Elige otro nombre.'}</p>}
        <button className="btn btn-primary btn-block" disabled={inventory.busy || renaming.name.trim().length < 2 || renaming.name.trim() === renamedSupply.name || Boolean(duplicate && !canMerge)}>
          {inventory.busy ? 'Guardando…' : duplicate ? 'Revisar unión' : 'Guardar nombre'}<Check size={17}/>
        </button>
      </form>}
    </Modal>}
    {confirmPending && <Modal title="¿Cambiar a pendiente?" close={() => setConfirmPending(null)}><div className="form-stack"><p>La compra volverá a quedar pendiente.</p><div className="form-actions"><button className="btn btn-ghost" onClick={() => setConfirmPending(null)}>Cancelar</button><button className="btn btn-primary" disabled={inventory.busy} onClick={async () => { const ok = await inventory.updatePurchase(confirmPending, 'unpaid'); if (ok) setConfirmPending(null) }}><Check size={17}/>Sí, dejar pendiente</button></div></div></Modal>}
  </div>
}
