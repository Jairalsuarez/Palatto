import { useEffect, useId, useRef, useState } from 'react'
import { Camera, CheckCheck, Image as ImageIcon } from 'lucide-react'
import { ReceiptPreviewThumb } from './ReceiptViewer'
import type { Restaurant } from './lib/useRestaurant'
import { dismissReceiptChooser, openReceiptChooser } from './lib/receiptChooserHistory'

export type ReceiptUploadState = 'idle' | 'uploading' | 'failed'

export function ReceiptUpload({ app, value, onChange, title = 'Subir comprobante', uploadedLabel = 'Comprobante cargado', onUploadState, optional = false }: {
  app: Restaurant
  value: string | null
  onChange: (value: string | null) => void
  title?: string
  uploadedLabel?: string
  onUploadState?: (state: ReceiptUploadState) => void
  optional?: boolean
}) {
  const camera = useRef<HTMLInputElement>(null)
  const gallery = useRef<HTMLInputElement>(null)
  const choices = useId()
  const [choosing, setChoosing] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => () => { dismissReceiptChooser(choices, true) }, [choices])

  async function upload(input: HTMLInputElement) {
    const file = input.files?.[0]
    input.value = ''
    if (!file || uploading) return
    dismissReceiptChooser(choices)
    setExpanded(false)
    setUploading(true)
    setError('')
    onChange(null)
    onUploadState?.('uploading')
    try {
      onChange(await app.upload(file))
      onUploadState?.('idle')
    } catch (caught) {
      onChange(value)
      setError(caught && typeof caught === 'object' && 'message' in caught ? String(caught.message) : 'No se pudo subir la imagen.')
      onUploadState?.('failed')
    } finally {
      setUploading(false)
    }
  }

  return <div className="upload receipt-upload">
    <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={event => void upload(event.currentTarget)}/>
    <input ref={gallery} type="file" accept="image/*" hidden onChange={event => void upload(event.currentTarget)}/>
    {value && <button className={`receipt-upload-preview${expanded ? ' is-expanded' : ''}`} type="button" aria-expanded={expanded}
      onClick={() => setExpanded(current => !current)}>
      <ReceiptPreviewThumb key={value} app={app} path={value} alt="Foto adjunta"/>
      <span><strong><CheckCheck size={16} aria-hidden="true"/>{uploadedLabel}</strong><small>{expanded ? 'Reducir foto' : 'Ampliar foto'}</small></span>
    </button>}
    <button className="btn btn-ghost btn-block" type="button" aria-expanded={choosing} aria-controls={choices} disabled={uploading}
      onClick={() => {
        if (choosing) {
          dismissReceiptChooser(choices)
        } else {
          openReceiptChooser(choices, () => setChoosing(false))
          setChoosing(true)
        }
      }}><ImageIcon size={18}/>{value ? 'Cambiar foto' : title}{optional && !value && ' (opcional)'}</button>
    <div id={choices} className="receipt-source-options" hidden={!choosing}>
      <button type="button" className="btn btn-ghost" onClick={() => camera.current?.click()}><Camera size={18}/>Tomar foto</button>
      <button type="button" className="btn btn-ghost" onClick={() => gallery.current?.click()}><ImageIcon size={18}/>Elegir foto</button>
    </div>
    {uploading && <p className="tiny center" role="status">Preparando y subiendo la foto…</p>}
    {error && <p className="alert alert-error" role="alert">{error}</p>}
    {error && (optional || value) && <button className="link-button" type="button" onClick={() => {
      setError('')
      onUploadState?.('idle')
    }}>{value ? 'Conservar foto anterior' : 'Continuar sin foto'}</button>}
  </div>
}
