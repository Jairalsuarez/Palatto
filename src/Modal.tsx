import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { X } from 'lucide-react'

export function Modal({ title, children, close, large = false, page = false, lockScroll = true }: { title: string; children: ReactNode; close: () => void; large?: boolean; page?: boolean; lockScroll?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    const previous = document.activeElement as HTMLElement | null
    const overflow = document.body.style.overflow
    dialog.showModal()
    if (lockScroll) document.body.style.overflow = 'hidden'
    return () => {
      dialog.close()
      if (lockScroll) document.body.style.overflow = overflow
      if (previous?.isConnected) previous.focus()
    }
  }, [lockScroll])
  return <dialog ref={ref} className={`dialog native-dialog ${page ? 'dialog-page' : large ? 'dialog-large' : ''}`} aria-label={title}
    onCancel={event => { event.preventDefault(); close() }}>
    <header><h2>{title}</h2><button type="button" className="icon-button" aria-label="Cerrar" onClick={close}><X /></button></header>
    {children}
  </dialog>
}
