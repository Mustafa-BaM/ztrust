import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { registerSW } from 'virtual:pwa-register'
import App from './App'
import { LangProvider } from './lib/i18n'
import { startHub } from './lib/hub'
import { startNet } from './lib/net'
import { startOutbox } from './lib/offline'
import { SessionProvider } from './lib/session'
import './styles.css'

registerSW({ immediate: true })
startNet()
window.addEventListener('load', () => { startOutbox(); void startHub() })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LangProvider>
      <SessionProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </SessionProvider>
    </LangProvider>
  </StrictMode>,
)
