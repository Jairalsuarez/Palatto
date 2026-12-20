import { Component, lazy, StrictMode, Suspense, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { AppLoading } from './AppLoading'
import './index.css'
import './App.css'

const App = lazy(() => import('./App'))
const PickupTracking = lazy(() => import('./PickupTracking').then(module => ({ default: module.PickupTracking })))

const AuthorPage = lazy(() => import('./AuthorPage').then(module => ({ default: module.AuthorPage })))
const showAuthor = ['/jair', '/jair/cupon'].includes(window.location.pathname.replace(/\/$/, '')) || new URLSearchParams(window.location.search).get('autor') === 'jair'
const pickupParams = new URLSearchParams(window.location.hash.slice(1))
const pickupToken = pickupParams.get('retiro')

class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? <AppLoading failed/> : this.props.children }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <Suspense fallback={<AppLoading/>}>
        {showAuthor ? <AuthorPage/> : pickupToken ? <PickupTracking token={pickupToken} whatsapp={pickupParams.get('origen') === 'whatsapp'}/> : <App />}
      </Suspense>
    </AppErrorBoundary>
  </StrictMode>,
)
