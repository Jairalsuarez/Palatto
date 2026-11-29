import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './App.css'

const App = lazy(() => import('./App'))
const PickupTracking = lazy(() => import('./PickupTracking').then(module => ({ default: module.PickupTracking })))

const AuthorPage = lazy(() => import('./AuthorPage').then(module => ({ default: module.AuthorPage })))
const showAuthor = window.location.pathname.replace(/\/$/, '') === '/jair' || new URLSearchParams(window.location.search).get('autor') === 'jair'
const pickupToken = new URLSearchParams(window.location.hash.slice(1)).get('retiro')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={<p className="page-loading" role="status">Cargando Palatto…</p>}>
      {showAuthor ? <AuthorPage/> : pickupToken ? <PickupTracking token={pickupToken}/> : <App />}
    </Suspense>
  </StrictMode>,
)
