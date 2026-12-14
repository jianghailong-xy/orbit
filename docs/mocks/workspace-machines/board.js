const scenes = [
  ['onboarding', 'First workspace', 'Choose a source while Orbit Cloud provisions in the background. With one machine, there is no picker.', 'onboarding'],
  ['connect', 'Connect GitHub', 'Connect in place, then return to repository selection with the source still selected.', 'setup'],
  ['github', 'Create from GitHub', 'Search repositories in recent-push order. Mark private repos, offer an optional branch, and show machine selection only when there is a choice.', 'create'],
  ['local', 'Create from a machine', 'Pick a machine and probe an existing path or name a new folder. Entry from machine settings preselects this mode and machine.', 'setup'],
  ['local-new', 'Name a new folder', 'Show where the folder will be created on the selected machine.'],
  ['machines', 'Machine priority', 'Drag to change priority. Auto machines join the ordered pool. Manual-only machines stay available for explicit overrides.', 'settings'],
  ['add', 'Add a machine', 'List unattached machines only. Clone by default or opt into an existing folder under home or the repos root.'],
  ['add-existing', 'Attach an existing folder', 'Show the allowed folder roots before confirming the attachment.'],
  ['last', 'Last machine', 'Keep Remove disabled and explain why on hover or focus, or on tapping the adjacent info control.'],
  ['local-settings', 'Local-folder workspace', 'Keep its location read-only in Machines. The machine and folder stay together.'],
  ['auto', 'Composer · Auto', 'Show the server recommendation and each machine’s availability. Use the recommended machine for engine, model, and account lookup.', 'composer'],
  ['override', 'Composer · Override', 'An explicit override uses that machine for this session, without changing workspace priority.', 'composer'],
  ['empty', 'No machines · Composer', 'Keep existing conversations readable, disable Send, and offer a direct route to Add a machine.'],
  ['empty-settings', 'No machines · Settings', 'A deleted runner can leave its GitHub workspace with no attachments. Recover without recreating the workspace.'],
  ['sync', 'SubAgent sync', 'Show the target machine and inbound short SHA. Show the returned SHA only after write-capable changes sync back.'],
];

const icon = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="${d}"/></svg>`;
const screen = icon('M3 4h18v12H3z M8 21h8 M12 16v5');
const git = icon('M6 5v14m0-4c8 0 12-3 12-10 M4 5a2 2 0 1 1 4 0 2 2 0 0 1-4 0 M16 5a2 2 0 1 1 4 0 2 2 0 0 1-4 0');
const chip = (label, tone = '') => `<span class="chip ${tone}">${label}</span>`;
const button = (text, cls = '', attrs = '') => `<button type="button" class="${cls}" ${attrs}>${text}</button>`;
const input = (label, value = '', placeholder = '') => `<label>${label}<input value="${value}" placeholder="${placeholder}"></label>`;
const select = (label, options, attrs = '') => `<select aria-label="${label}" ${attrs}>${options.map(x => `<option>${x}</option>`).join('')}</select>`;
const head = (title, desc, kicker = '') => `<header class="head">${kicker ? `<span class="eyebrow">${kicker}</span>` : ''}<h1>${title}</h1><p>${desc}</p></header>`;
const noMachines = 'No machines attached. Add a machine to start new sessions in this workspace.';

function create(kind) {
  const first = kind === 'onboarding', newFolder = kind === 'local-new', local = kind === 'local' || newFolder, connect = kind === 'connect';
  return `${head('Create workspace', 'Choose where your workspace starts.', first ? 'Welcome to Orbit' : 'Workspaces')}
    <section class="card stack fields" aria-label="Workspace source">
      <div class="pair">
        ${button(git+'From GitHub', 'choice'+(!local?' selected':''), `aria-pressed="${!local}"`)}
        ${button(screen+'From a machine', 'choice'+(local?' selected':''), `aria-pressed="${local}"`)}
      </div>
      <p class="subtle">${local ? 'Uses a folder on this machine. Stays on this machine.' : 'Clone from GitHub. You can attach more machines to this workspace later.'}</p>
      ${first ? '<div class="notice"><b>Orbit Cloud is getting ready</b><br>You can connect GitHub while your machine starts.</div>' : ''}
      ${first || connect ? `<div class="repo stack"><b>Connect GitHub to choose a repository</b><div>${button('Connect GitHub','primary')}</div></div>` : local ? `
        <label>Machine${select('Machine',['Lab Mac · Online','Orbit Cloud · Asleep','Connect a machine…'])}</label>
        <div class="pair">${button('Existing folder',newFolder?'':'selected',`aria-pressed="${!newFolder}"`)}${button('New folder',newFolder?'selected':'',`aria-pressed="${newFolder}"`)}</div>
        ${newFolder ? input('Folder name','orbit-docs') : input('Folder','/Users/dev/repos/orbit-docs')}
        <p class="quiet">${newFolder ? 'Creates /Users/dev/repos/orbit-docs on Lab Mac' : '✓ Folder found on Lab Mac'}</p>
        ${input('Workspace name','Orbit Docs')}
        <div class="row foot">${button('Cancel')}${button('Create workspace','primary')}</div>` : `
        ${input('Repository','orbit','Search repositories')}
        <div aria-label="Repositories ordered by recent push">
          <div class="repo row spread selected"><b>example/orbit-docs</b><small>Private · Pushed today ✓</small></div>
          <div class="repo row spread"><b>example/orbit-site</b><small>Pushed yesterday</small></div>
        </div>
        <label>Branch (optional)${select('Branch',['main (default)','release'])}</label>
        ${input('Workspace name','Orbit Docs')}
        <div class="repo"><b>Run on</b><div class="row"><label class="check"><input type="checkbox" checked>Orbit Cloud</label><label class="check"><input type="checkbox" checked>Lab Mac</label></div><p class="quiet">Add more anytime in workspace settings.</p></div>
        <div class="row foot">${button('Cancel')}${button('Create workspace','primary')}</div>`}
    </section>`;
}

function machine(name, os, live, path, status, mode, first = false, last = false) {
  const tone = status === 'Ready' ? 'good' : status === 'Failed' ? 'bad' : 'warn';
  return `<article class="card machine ${status.startsWith('Cloning') ? 'drag' : ''}" aria-label="${name}">
    ${button('⠿','handle',`aria-label="Reorder ${name}"`)}
    <div><div class="row"><h3>${name}</h3>${chip(os)}${first ? chip('1st priority','blue') : ''}</div>
      <div class="path">${path}</div><div class="row">${chip(live, live === 'Online' ? 'good' : '')} ${chip(status,tone)} ${status === 'Failed' ? button('Retry','small') : ''}</div>
    </div>
    <div class="controls row">${select(name+' routing',[mode,mode==='Auto'?'Manual only':'Auto'],'class="mode"')} ${button('Remove','small',last?'disabled aria-describedby="last-tip"':'')} ${last ? button('ⓘ','small','aria-label="Why Remove is unavailable" aria-describedby="last-tip"') : ''}</div>
  </article>`;
}

function settings(kind) {
  if (kind === 'local-settings') return head('Machines','Manage where this workspace runs.','Workspace settings') +
    '<div class="card stack"><div class="row"><h3>Lab Mac</h3>'+chip('macOS')+chip('Online','good')+'</div><div class="path">/Users/dev/repos/orbit-docs</div><p>Local-folder workspaces run on one machine.</p></div>';
  if (kind === 'empty-settings') return head('Machines','Manage where this workspace runs.','Workspace settings') +
    `<div class="card empty stack"><strong>${noMachines}</strong><div>${button('+ Add machine','primary')}</div></div>`;
  const existing = kind === 'add-existing';
  if (kind === 'add' || existing) return head('Add a machine','Attach another machine to Orbit Docs.','Workspace settings / Machines') +
    `<section class="card stack fields"><label>Machine${select('Machine',['Build Box · Online','Studio Mac · Online'])}</label>
      <label class="check"><input type="radio" name="source" ${existing?'':'checked'}>Clone automatically</label>
      <label class="check"><input type="radio" name="source" ${existing?'checked':''}>Use existing folder</label>
      ${existing ? input('Folder','/home/dev/repos/orbit-docs') + '<p class="quiet">Choose a folder under home or the repos root.</p>' : '<p class="quiet">Orbit clones the repository onto Build Box.</p>'}
      <div class="row foot">${button('Cancel')}${button('Add','primary')}</div></section>`;
  const last = kind === 'last';
  return `${head('Machines','Drag to reorder. Auto uses the first eligible machine in priority order.','Workspace settings')}
    <div class="stack">
      <div class="row spread"><span class="subtle">${last?'1 attached machine':'3 attached machines'}</span>${button('+ Add machine','primary')}</div>
      <div class="machine-list">
        ${machine('Orbit Cloud','Linux','Asleep','~/repos/orbit-docs','Ready','Auto',true,last)}
        ${last ? '<div class="tip" id="last-tip" role="tooltip">Cannot remove the last machine. Delete the workspace instead.</div>' :
          machine('Lab Mac','macOS','Online','~/Development/Documentation/orbit-docs','Cloning 42%','Auto')+
          machine('Render Station','Linux · GPU','Provisioning','~/repos/orbit-docs','Failed','Manual only')}
      </div>
      ${last ? '' : '<p class="quiet">Manual-only machines run sessions only when explicitly selected.</p>'}
    </div>`;
}

function composer(kind) {
  const empty=kind==='empty', auto=kind==='auto', override=kind==='override', sync=kind==='sync';
  return `${sync ? `<section class="transcript stack">
    ${head('Check the build guide','Orbit Docs · Session','Transcript')}
    <p class="bubble">Check the build guide against macOS and update the example.</p>
    <article class="card sync stack"><div class="row spread"><h3>SubAgent · Verify macOS instructions</h3>${chip('Completed','good')}</div>
      <div class="row">${chip('Lab Mac · synced 8f3a1c2','blue')}${chip('returned 9d0e4b1','good')}</div>
      <p class="subtle">Updated the install command and verified the example.</p>
    </article></section>` : `<section class="transcript">${head(empty?'Orbit Docs':'New session',empty?'Previous conversations are still available.':'Start a conversation in Orbit Docs.',empty?'Workspace':'Orbit Docs')}
    ${empty ? '<div class="card"><b>Check the build guide</b><p class="quiet">Previous session · View transcript</p></div>' : ''}</section>`}
    ${auto ? `<div class="card menu" aria-label="Machine choices">
      <div class="option selected"><b>Auto (priority order)</b><b>✓</b><small>Recommended: Orbit Cloud</small></div>
      <div class="option"><b>Orbit Cloud</b>${chip('Asleep')}<small>Wakes when the session starts</small></div>
      <div class="option"><b>Lab Mac</b>${chip('Cloning 42%','warn')}<small>Waiting for the repository</small></div>
      <div class="option"><b>Render Station</b>${chip('Manual only')}<small>Clone failed · Retry in Machines</small></div>
    </div>` : ''}
    <section class="composer stack" aria-label="Session composer">
      ${empty ? `<div class="notice stack"><p>${noMachines}</p><div>${button('Add a machine','primary')}</div></div>` : ''}
      <textarea aria-label="Message" placeholder="${empty ? 'Attach a machine to start a session' : 'Ask Orbit to work on this workspace…'}" ${empty?'disabled':''}>${auto||override?'Check the build guide':''}</textarea>
      <div class="row spread"><div class="row">
        ${button(override?'Codex ▾':'Claude Code ▾','small',empty?'disabled':'')}
        ${empty||sync?'':button(override?'Lab Mac ▾':'Auto · Orbit Cloud ▾','small pill'+(auto?' selected':''),`aria-label="Machine: ${override?'Lab Mac override':'Auto, Orbit Cloud recommended'}" aria-expanded="${auto}"`)}
      </div>${button('Send','primary small',empty||sync?'disabled':'')}</div>
      ${override ? '<p class="quiet">Machine override for this session · Lab Mac is online and ready</p>' : ''}
    </section>`;
}

function frame(id) {
  const isCreate = ['onboarding','connect','github','local','local-new'].includes(id);
  const isChat = ['auto','override','empty','sync'].includes(id);
  const count = id.startsWith('empty') ? '0 machines' : id==='last' ? '1 machine' : '3 machines';
  const crumb = isCreate ? 'Workspaces' : isChat ? 'Workspaces / Orbit Docs' : 'Workspace settings / Orbit Docs';
  return `<div class="frame"><aside class="rail"><div class="brand"><span class="mark">◎</span><b>Orbit</b></div>
    <div>Projects</div><div>Tasks</div><div>Scheduled</div><div>Wiki</div><div>Drive</div>
    <div class="row spread"><b>Workspaces</b><span aria-hidden="true">＋</span></div>
    ${id==='onboarding' ? '<div class="current">Create workspace</div>' : `<div class="current">Orbit Docs ${id==='local-settings'?'':chip(count,count.startsWith('0')?'warn':'')}</div>`}
    <div class="end">R &nbsp; Review Account</div></aside>
    <main class="surface"><div class="top"><span aria-hidden="true">‹</span><b>${crumb}</b>${isChat && !['sync','empty'].includes(id) ? chip(count) : ''}</div>
      <div class="content ${isCreate?'narrow':isChat?'chat':''}">${isCreate?create(id):isChat?composer(id):settings(id)}</div>
    </main></div>`;
}

function shots(dir, id, title, live) {
  return `<div class="shots">${[['desktop','1280 × 900'],['mobile','393 × 852']].map(([device,size])=>{
    const src=`${dir}/${id}-${device}.png`;
    return `<figure><a href="${src}"><img src="${src}" alt="${title}, ${device}" loading="lazy"></a><figcaption>${size}${live?' · <a href="?frame='+id+'">HTML frame</a>':''}</figcaption></figure>`;
  }).join('')}</div>`;
}

const state = new URLSearchParams(location.search).get('frame');
document.querySelector('#root').innerHTML = scenes.some(([id])=>id===state) ? frame(state) :
  `<main class="board"><header class="intro"><div class="eyebrow">Orbit design review · Gate G5</div>
    <h1>Workspace machines</h1><p>Choose the source first. Set machine priority once for the workspace, then override it only when a session needs a different machine.</p></header>
    <nav class="row" aria-label="Review sections"><a href="#onboarding">Creation & onboarding</a><a href="#machines">Machines</a><a href="#auto">Composer routing</a><a href="#empty">Recovery</a><a href="#sync">SubAgent sync</a></nav>
    ${scenes.map(([id,title,note,before],i)=>`<section class="review" id="${id}">
      <div class="eyebrow">Proposed frame ${String(i+1).padStart(2,'0')}</div><h2>${title}</h2><p>${note}</p>
      ${shots('after',id,title,true)}
      ${before?`<details class="baseline"><summary>Compare with current web client</summary>${shots('before',before,'Current web client',false)}</details>`:''}
    </section>`).join('')}
    <footer>Static design proposal · Synthetic account and repository data · No client implementation</footer></main>`;
