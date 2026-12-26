import { ShieldCheck } from 'lucide-react'
import type { MessagingCommand, MessagingView } from '../shared/messaging'

export function DeviceVerifications({ flows, busy, online, run }: {
  flows: MessagingView['verifications']; busy: boolean; online: boolean
  run: (input: Extract<MessagingCommand, { action: 'verification' }>) => Promise<boolean>
}): React.JSX.Element {
  return <>
    {flows.map(flow => <section className="verification" aria-label="Device verification" key={flow.id}>
        <h2><ShieldCheck size={17} aria-hidden="true" />Device verification</h2>
        <p>{flow.userId} · {flow.deviceId}</p>
        {flow.stage === 'incoming' && <button className="secondary" disabled={busy || !online}
          onClick={() => void run({ action: 'verification', id: flow.id, response: 'accept' })}>Accept verification</button>}
        {flow.stage === 'waiting' && <p>Waiting for the other device…</p>}
        {flow.stage === 'confirmed' && <p>Waiting for the other device to confirm…</p>}
        {flow.stage === 'compare' && <>
          <p>Compare with the other device over a trusted call or in person.</p>
          {flow.emoji && <ol className="sas-codes" aria-label="Verification emojis">{flow.emoji.map(([symbol, name], index) =>
            <li key={index}><span aria-hidden="true">{symbol}</span>{name}</li>)}</ol>}
          {flow.decimal && <p className="sas-digits">{flow.decimal.join(' · ')}</p>}
          <div className="chat-actions">
            <button className="secondary" disabled={busy || !online} onClick={() => void run({ action: 'verification', id: flow.id, response: 'match' })}>They match</button>
            <button className="secondary" disabled={busy || !online} onClick={() => void run({ action: 'verification', id: flow.id, response: 'mismatch' })}>They differ</button>
          </div>
        </>}
        {flow.stage === 'done' || flow.stage === 'cancelled' ? <p role="status">{flow.stage === 'done' ? 'Device verification complete.' : 'Device verification cancelled.'}</p> :
          <button className="text-button" disabled={busy || !online} onClick={() => void run({ action: 'verification', id: flow.id, response: 'cancel' })}>Cancel verification</button>}
      </section>)}
  </>
}
