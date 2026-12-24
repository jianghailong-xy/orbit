import React from 'react';
import { WarningFilled, ClockCircleFilled, CloseCircleFilled } from '@ant-design/icons';
export type Preview = string[];
export function Details({state, expanded = false}: {state: Preview; expanded?: boolean}) {
  return <details className="failure-details" open={expanded}>
    <summary>Show details</summary>
    <div className="failure-raw">{state[9]}</div>
    <div>Code: <code>{state[8]}</code></div>
    <div>Session id: <code>35GExampleSession01</code></div>
    <button className="chat-quota-retry" onClick={() => navigator.clipboard.writeText(state[9] + '\n' + state[8] + '\n35GExampleSession01')}>Copy</button>
  </details>;
}
export function FailureCard({state, provider = false, never = false, expanded = false}: {state: Preview; provider?: boolean; never?: boolean; expanded?: boolean}) {
  const [on, setOn] = React.useState(false);
  const [, , title, body, main, second, , tone] = state;
  const Icon = tone === 'grey' ? ClockCircleFilled : tone === 'red' ? CloseCircleFilled : WarningFilled;
  return <div className={never ? 'chat-authfix failure-preview' : 'chat-quota failure-preview'} data-tone={tone}>
    <div className="chat-quota-head"><Icon className="failure-icon"/><div className="chat-quota-title">{title}</div></div>
    <div className={never ? 'chat-authfix-desc' : 'chat-quota-msg'}>{body}</div>
    {provider && <div className="chat-quota-auto"><div className="chat-quota-auto-txt"><div className="chat-quota-auto-l">Auto-retry</div></div><button className="sw" role="switch" aria-label="Auto-retry" aria-checked={on} data-on={on} onClick={() => setOn(!on)}/></div>}
    <div className="chat-quota-actions">
      {!provider && <button className="chat-quota-retry" data-primary="true">{main}</button>}
      {second === "Show details" ? <Details state={state} expanded={expanded}/> : <button className="chat-quota-retry">{second}</button>}
    </div>
    {second !== "Show details" && <Details state={state} expanded={expanded}/>}
  </div>;
}
