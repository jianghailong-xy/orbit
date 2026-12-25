import React from 'react';
import {createRoot} from 'react-dom/client';
import {MessageOutlined} from '@ant-design/icons';
import {SessionMarkChips, SessionRowIcons} from '../../../../src/web/src/components/SessionStateDisplay';
import {SESSION_MARKS} from '../../../../src/web/src/lib/sessionDisplay';
import {AutoRetryCard} from '../../../../src/web/src/components/Transcript';
import {RunNeverStartedCard} from '../../../../src/web/src/components/RunNeverStartedCard';
import {FailureCard} from './Prototype';
import '../../../../src/web/src/index.css';
import './prototype.css';
import states from './states.json';
const params = new URLSearchParams(location.search);
const today = params.get('state') === 'today';
const state = states.find(s => s[0] === params.get('state')) || states[1];
document.documentElement.dataset.theme = params.get('theme') || 'light';
const mark = today ? 'FAILED' : state[7] === 'amber' ? 'NEEDS_YOU' : state[0] === 'harness-armed' ? 'RETRYING' : 'FAILED';
if (!today) Object.assign(SESSION_MARKS[mark], {word: state[6], tone: state[7]});
const chips = <SessionMarkChips marks={[mark]}/>;
const title = 'Review the release';
const expanded = params.has('expanded');
createRoot(document.getElementById('root')!).render(<div className="scene">
  <div className="session-row"><span className="session-icon"><MessageOutlined style={{color:'var(--text-3)'}}/></span><div className="session-main"><div className="session-title-row"><span className="session-title">{title}</span>{today && <SessionRowIcons icons={['FAILED']}/>}<span className="session-time">2m</span></div><div className="session-sub"><span className="session-preview">Idle</span>{!today && chips}</div></div></div>
  <div className="workspace-header"><div className="workspace-header-main"><div className="workspace-title-line"><div className="workspace-name">{title}</div></div><div className="workspace-sub"><span className="session-head-state">Idle {chips}</span> · studio-mac</div></div></div>
  {!today && <div className="conversation">{state[0] === 'limit' || state[0] === 'unavailable' ? <AutoRetryCard message={state[9]} variant={state[0] === 'limit' ? 'quota' : 'apiError'} preview={state}/> : state[0] === 'setup' || state[0] === 'policy-gate' ? <RunNeverStartedCard preview={state} never={{} as never} actions={{}}/> : <FailureCard state={state} expanded={expanded}/>}</div>}
</div>);
