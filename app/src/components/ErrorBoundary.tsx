import { Component, type ReactNode } from 'react'
import { useT } from '../lib/i18n'
import { report } from '../lib/monitor'

/** When a screen breaks, the person sees a plain message and a way back instead of a blank page; the fault is reported. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: unknown) { report('render', error) }
  render() { return this.state.failed ? <Crashed /> : this.props.children }
}

function Crashed() {
  const { t } = useT()
  return (
    <div className="auth" role="alert">
      <div className="auth-card">
        <h1 className="crash-h">{t('This screen stopped working')}</h1>
        <p className="muted">{t('Nothing you saved is lost. Load the app again; if it happens again in the same place, tell us what you were doing.')}</p>
        <div className="row wrap">
          <button id="crash-reload" className="primary" onClick={() => window.location.reload()}>{t('Load again')}</button>
          <button className="ghost" onClick={() => { window.location.href = '/' }}>{t('Go to the first screen')}</button>
        </div>
      </div>
    </div>
  )
}
