import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './App.css'

const App = lazy(() => import('./App'))
const PickupTracking = lazy(() => import('./PickupTracking').then(module => ({ default: module.PickupTracking })))

const pickupToken = new URLSearchParams(window.location.hash.slice(1)).get('retiro')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={<p className="page-loading" role="status">Cargando Palatto…</p>}>
      {pickupToken ? <PickupTracking token={pickupToken}/> : <App />}
    </Suspense>
  </StrictMode>,
)
