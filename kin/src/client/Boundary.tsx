/**
 * A readable face for a broken page. Before this, anything that threw while her page was drawing (or
 * an unhandled promise rejection) left a blank screen with no way back — worst on a phone, where the
 * console is out of reach. The page still draws what it can; this panel replaces it when drawing fails.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react'

interface State {
  /** Something drew wrong: the panel replaces the page until it is tried again. */
  error?: Error
  /** Something failed outside drawing (an effect, a promise): the page stays, with a line saying so. */
  note?: string
}

export class Boundary extends Component<{ children: ReactNode }, State> {
  state: State = {}

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('kin page failed to draw', error, info.componentStack)
  }

  componentDidMount() {
    window.addEventListener('unhandledrejection', this.rejected)
    window.addEventListener('error', this.raised)
  }

  componentWillUnmount() {
    window.removeEventListener('unhandledrejection', this.rejected)
    window.removeEventListener('error', this.raised)
  }

  private rejected = (event: PromiseRejectionEvent) => {
    const reason = event.reason
    const message = reason instanceof Error ? reason.message : String(reason ?? '未知错误')
    console.error('kin page rejected', reason)
    this.setState((now) => (now.error ? now : { note: message }))
  }

  private raised = (event: ErrorEvent) => {
    console.error('kin page raised', event.error ?? event.message)
    this.setState((now) => (now.error ? now : { note: event.message || '未知错误' }))
  }

  private again = () => this.setState({ error: undefined, note: undefined })

  render() {
    const { error, note } = this.state
    if (error) {
      return (
        <div className="kin kin-boot-fail" role="alert">
          <div className="kin-boot-panel kin-glass">
            <strong>她的页面没打开</strong>
            <p>{error.message || '未知错误'}</p>
            <p className="kin-boot-hint">这个问题已经被记下来了，可以再试一次。</p>
            <div className="kin-boot-actions">
              <button type="button" className="kin-boot-retry" onClick={this.again}>再试一次</button>
              <button type="button" className="kin-boot-reload" onClick={() => location.reload()}>重新加载</button>
            </div>
          </div>
        </div>
      )
    }
    return (
      <>
        {this.props.children}
        {note ? (
          <div className="kin-boot-note" role="status">
            <span>刚才有一步没能完成：{note}</span>
            <button type="button" onClick={() => this.setState({ note: undefined })} aria-label="知道了">×</button>
          </div>
        ) : null}
      </>
    )
  }
}
