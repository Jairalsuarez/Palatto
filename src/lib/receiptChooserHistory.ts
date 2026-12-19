let chooser: { id: string; dismiss: () => void; closing: boolean } | undefined

export function openReceiptChooser(id: string, dismiss: () => void) {
  chooser = { id, dismiss, closing: false }
  window.history.pushState({ ...window.history.state, palattoReceiptChooser: id }, '')
}

export function dismissReceiptChooser(id = chooser?.id, unmounting = false): boolean {
  if (!chooser || chooser.id !== id) return false
  if (unmounting) chooser.dismiss = () => undefined
  if (chooser.closing) return true
  if (window.history.state?.palattoReceiptChooser === id) {
    chooser.closing = true
    window.history.back()
  } else {
    const { dismiss } = chooser
    chooser = undefined
    dismiss()
  }
  return true
}

export function consumeReceiptChooserBack(): boolean {
  if (window.history.state?.palattoReceiptChooser) return true
  if (!chooser) return false
  const { dismiss } = chooser
  chooser = undefined
  dismiss()
  return true
}

export function reuseReceiptChooserEntry(): boolean {
  if (!chooser || window.history.state?.palattoReceiptChooser !== chooser.id) return false
  const { dismiss } = chooser
  chooser = undefined
  dismiss()
  return true
}
