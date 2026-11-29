import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

import { PickupTracking } from './PickupTracking'

const pickupToken = new URLSearchParams(window.location.hash.slice(1)).get('retiro')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {pickupToken ? <PickupTracking token={pickupToken}/> : <App />}
  </StrictMode>,
)
