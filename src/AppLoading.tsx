import { useEffect, useState } from 'react'

export function reloadPage() {
  if (window.reloadPalatto) window.reloadPalatto()
  else window.location.reload()
}

export function AppLoading({ failed = false }: { failed?: boolean }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timeout = window.setTimeout(() => setSlow(true), 12000)
    return () => window.clearTimeout(timeout)
  }, [])
  const retry = slow || failed
  return <div className="loading" role="status">
    <img src="/palatto-logo-small.png" width="66" height="66" alt=""/>
    <p>{failed ? 'No se pudo cargar Palatto.' : slow ? 'Palatto está tardando en cargar.' : 'Cargando…'}</p>
    {retry && <button type="button" className="btn btn-primary" onClick={reloadPage}>Volver a cargar</button>}
  </div>
}
