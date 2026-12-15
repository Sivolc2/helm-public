// Helm web client — vanilla JS. Left: projects → worktrees. Centre: project view (mission, system diagram, ledger) or a session.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS = (k, v) => (v === undefined ? JSON.parse(localStorage.getItem('helm.' + k) || 'null') : localStorage.setItem('helm.' + k, JSON.stringify(v)));
const S = { projects: [], sessions: [], packs: [], config: {}, rateLimit: null, view: 'projects', pid: LS('pid'), sel: null, tab: 'convo', events: [], typing: '', models: null, skills: null, showArchived: false, open: LS('open') || {}, draft: '' };
const main = $('#main'), tree = $('#tree');

async function api(path, body, method) {
  const r = await fetch('/api/' + path, body !== undefined || method ? { method: method || 'POST', headers: { 'x-helm-ui': '1' }, body: body !== undefined ? JSON.stringify(body) : undefined } : undefined);
  if (r.status === 401) { location.href = '/'; throw new Error('pair'); }
  const j = await r.json();
  if (!r.ok) { toast(j.error || 'Request failed'); throw new Error(j.error); }
  return j;
}
let toastT;
function toast(msg, ok) { const t = $('#toast'); t.style.borderColor = ok ? 'var(--green)' : ''; t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 5000); }
const money = (n) => '$' + (n || 0).toFixed(n >= 10 ? 0 : 2);
const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`; };
const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const proj = (id) => S.projects.find((p) => p.id === id);
const sessOf = (pid) => S.sessions.filter((s) => s.projectId === pid && (S.showArchived || !s.archived));
const stat = (s) => (s.archived ? 'archived' : s.status);
const WHY = { running: 'working', needs: 'needs you', review: 'ready for review', idle: 'turn finished', error: 'failed', stopped: 'stopped', archived: 'archived' };
const cur = () => S.sessions.find((s) => s.id === S.sel);
const PERMS = [['auto', 'Auto: safe actions run, risky ones ask'], ['acceptEdits', 'Edits free, asks for the rest'], ['manual', 'Ask for everything'], ['plan', 'Plan only'], ['bypassPermissions', 'Bypass all (no prompts)']];

// ---------- chrome ----------
const VIEWS = [['projects', 'Projects'], ['skills', 'Skills'], ['knowledge', 'Knowledge'], ['models', 'Models'], ['profile', 'Profile'], ['devices', 'Devices'], ['settings', 'Settings']];
function chrome() {
  $('#nav').innerHTML = VIEWS.map(([k, n]) => `<button data-v="${k}" class="${S.view === k ? 'on' : ''}">${n}</button>`).join('');
  const act = S.sessions.filter((s) => !s.archived), today = new Date().toDateString();
  const n = (st) => act.filter((s) => s.status === st).length, need = n('needs') + n('error'), wk = S.rateLimit?.unifiedWindows?.seven_day?.utilization;
  $('#resources').innerHTML = `<div class="res cyan"><span class="label">Running</span><b>${n('running')}</b></div>
    <div class="res ${need ? 'amber' : ''}"><span class="label">Needs you</span><b>${need}</b></div>
    <div class="res"><span class="label">To review</span><b style="${n('review') ? 'color:var(--violet)' : ''}">${n('review')}</b></div>
    <div class="res" title="${S.config.billing === 'apiKey' ? 'Charged to the API key' : 'What today\'s usage would cost on the API. On your Claude login this is not a charge.'}"><span class="label">${S.config.billing === 'apiKey' ? 'Spend today' : 'Usage today · API-equiv'}</span><b>${money(act.filter((s) => new Date(s.updated).toDateString() === today).reduce((a, s) => a + (s.cost || 0), 0))}</b></div>
    ${wk !== undefined ? `<div class="res ${wk > 0.8 ? 'amber' : ''}"><span class="label">Week window</span><b>${Math.round(wk * 100)}%</b></div>` : ''}`;
  document.title = need + n('review') ? `(${need + n('review')}) Helm` : 'Helm';
  document.body.classList.toggle('wide', S.view !== 'projects');
  document.body.classList.toggle('picked', !!(S.pid && S.picked));
}
$('#nav').onclick = (e) => { const b = e.target.closest('button'); if (b) { S.view = b.dataset.v; render(); } };

// ---------- left: projects → worktrees ----------
function treeHtml() {
  let h = '';
  for (const p of S.projects) {
    const ss = sessOf(p.id), c = (st) => ss.filter((s) => s.status === st && !s.archived).length, open = S.open[p.id] !== false;
    h += `<button class="proj ${S.pid === p.id && !S.sel ? 'sel' : ''}" data-pid="${p.id}"><span>${open ? '▾' : '▸'} ${esc(p.name)}${p.meta ? ' ◈' : ''}</span>
      <span class="row" style="gap:6px;flex-wrap:nowrap"><span class="counts">${c('needs') + c('error') ? `<b class="c-needs">${c('needs') + c('error')}!</b>` : ''}${c('review') ? `<b class="c-review">${c('review')}▪</b>` : ''}${c('running') ? `<b class="c-run">${c('running')}●</b>` : ''}</span><span class="x" data-delp="${p.id}" title="Delete project from Helm">✕</span></span></button>`;
    if (!open) continue;
    const row = (s, d) => `<button class="wt ${S.sel === s.id ? 'sel' : ''} ${s.archived ? 'arch' : ''}" data-sid="${s.id}" style="padding-left:${22 + d * 14}px" title="${esc(s.title)} — ${WHY[stat(s)]}"><i class="${stat(s)}"></i><span class="n">${s.role === 'steward' ? '◆ steward' : esc(s.title)}</span><span class="by">${s.imported ? 'imp' : s.worktree ? '⎇' : ''}</span><span class="x" data-dels="${s.id}" title="Delete session${s.worktree && !s.imported ? ' and its worktree' : ''}">✕</span></button>` +
      ss.filter((x) => x.parentId === s.id).sort((a, b) => a.created - b.created).map((x) => row(x, d + 1)).join('');
    const roots = ss.filter((s) => !s.parentId || !ss.some((x) => x.id === s.parentId)).sort((a, b) => (b.role === 'steward') - (a.role === 'steward') || b.updated - a.updated);
    h += roots.map((s) => row(s, 0)).join('') || `<div class="by" style="padding:2px 22px 8px">no worktrees yet</div>`;
  }
  if (!S.projects.length) h += `<p class="dim" style="padding:16px">Add a project folder to begin. Each session works in its own git worktree.</p>`;
  return h + `<div class="foot"><button class="btn small" id="addP">Add project</button><button class="btn small" id="imp">Import 5 recent sessions</button><label class="c label"><input type="checkbox" id="arch" ${S.showArchived ? 'checked' : ''}> show archived</label></div>`;
}
// delete from the sidebar: asks once, and again if a worktree holds uncommitted changes
async function del(kind, id) {
  const s = kind === 'sessions' && S.sessions.find((x) => x.id === id), p = kind === 'projects' && proj(id);
  const kids = s ? S.sessions.filter((x) => x.parentId === s.id).length : 0;
  const what = s ? `Delete "${s.title}"${kids ? ` and the ${kids} session(s) started under it` : ''}?\n\n${s.imported ? 'It is an imported session: only its entry in Helm goes; the original session and its folder are untouched.' : s.worktree ? 'Its worktree folder is removed from disk. The branch ' + s.branch + ' and its commits are kept.' : 'It ran in place, so nothing on disk changes.'}`
    : `Delete "${p.name}" from Helm, with its sessions, plan and ledger?\n\nWorktrees Helm made for it are removed from disk (their branches and commits are kept). The project folder itself and its knowledge notes are untouched.`;
  if (!confirm(what)) return;
  let r = await api(`${kind}/${id}`, undefined, 'DELETE');
  if (r.needForce) { if (!confirm(`Uncommitted changes would be lost:\n\n${r.dirty.map((d) => `• ${d.title} (${d.files} file${d.files > 1 ? 's' : ''}, branch ${d.branch})`).join('\n')}\n\nDelete anyway? This cannot be undone.`)) return; r = await api(`${kind}/${id}?force=1`, undefined, 'DELETE'); }
  if (S.sel === id || (s && S.sel && !S.sessions.some((x) => x.id === S.sel))) S.sel = null; if (S.pid === id) { S.pid = null; S.sel = null; }
  load();
}
tree.onclick = async (e) => {
  const x = e.target.closest('.x'); if (x) { e.stopPropagation(); return x.dataset.dels ? del('sessions', x.dataset.dels) : del('projects', x.dataset.delp); }
  const w = e.target.closest('[data-sid]'); if (w) return openSession(w.dataset.sid);
  const p = e.target.closest('[data-pid]');
  if (p) { const id = p.dataset.pid; if (S.pid === id && !S.sel) S.open[id] = S.open[id] === false; else S.open[id] = true; LS('open', S.open); S.pid = id; LS('pid', id); S.sel = null; S.picked = true; S.view = 'projects'; return render(); }
  if (e.target.id === 'addP') return addProject();
  if (e.target.id === 'imp') { e.target.disabled = true; e.target.textContent = 'Reading transcripts…'; const r = await api('import', { n: 5 }); toast(r.length ? `Imported ${r.length} sessions` : 'Nothing new to import'); }
};
tree.onchange = (e) => { if (e.target.id === 'arch') { S.showArchived = e.target.checked; render(); } };

// ---------- project view ----------
// state of one plan step, as the user needs to see it
function nodeState(p, f) {
  if (f.status === 'implemented') return 'built';
  const s = S.sessions.find((x) => x.id === f.sid && !x.archived);
  if (s) return s.status === 'idle' || s.status === 'stopped' ? 'paused' : s.status;
  return (f.deps || []).every((d) => p.features.find((x) => x.id === d)?.status === 'implemented') ? 'ready' : 'waiting';
}
const NODE = { built: 'built', running: 'working', needs: 'needs you', review: 'ready for review', error: 'failed', paused: 'in worktree, idle', ready: 'ready to start', waiting: 'waiting on earlier steps' };
// The plan as a process DAG: columns are dependency levels, arrows run from a step to the steps that need it.
function planHtml(p) {
  const steps = p.features.filter((f) => f.plan), pl = p.plan;
  const head = `<div class="planhead"><div class="spread"><div class="row"><h2>Plan</h2>${pl ? `<span class="chip ${pl.status === 'agreed' ? 'ok' : 'amber'}">${pl.status === 'agreed' ? `agreed ${when(pl.agreedAt)} · rev ${pl.rev}` : pl.revised ? `changed by ${esc(pl.proposedBy)} since you agreed · rev ${pl.rev}` : `draft rev ${pl.rev} · awaiting your agreement`}</span>` : ''}</div>
    <div class="row"><button class="btn small" id="draftPlan">${pl ? 'Ask steward to revise' : 'Ask steward to draft a plan'}</button></div></div>
    ${pl ? `<textarea class="mission" id="planSum" style="margin-top:8px;min-height:44px" placeholder="Approach, in a few sentences">${esc(pl.summary)}</textarea>` : ''}</div>`;
  if (!steps.length) return head + `<div class="planempty"><p>No plan yet. The plan is the agreement between you and the agents: the steps, their order, and what done looks like for each. The steward drafts it, you agree, and only then can steps start.</p></div>`;
  const lvl = {}, level = (f, seen = []) => lvl[f.id] ?? (lvl[f.id] = seen.includes(f.id) ? 0 : Math.max(-1, ...(f.deps || []).map((d) => steps.find((x) => x.id === d)).filter(Boolean).map((d) => level(d, [...seen, f.id]))) + 1);
  steps.forEach((f) => level(f));
  const cols = []; steps.forEach((f) => (cols[lvl[f.id]] = cols[lvl[f.id]] || []).push(f));
  const BW = 210, BH = 92, GX = 64, GY = 18, rows = Math.max(...cols.map((c) => c.length)), W = cols.length * (BW + GX) - GX + 32, H = rows * (BH + GY) - GY + 24, pos = {};
  cols.forEach((c, i) => c.forEach((f, k) => (pos[f.id] = [16 + i * (BW + GX), 12 + k * (BH + GY) + (rows - c.length) * (BH + GY) / 2])));
  let edges = '';
  for (const f of steps) for (const d of f.deps || []) { if (!pos[d]) continue; const [x1, y1] = pos[d], [x2, y2] = pos[f.id], a = x1 + BW, b = y1 + BH / 2, c = y2 + BH / 2, done = p.features.find((x) => x.id === d)?.status === 'implemented';
    edges += `<path class="edge ${done ? 'done' : ''}" d="M${a} ${b} C ${a + GX / 2} ${b}, ${x2 - GX / 2} ${c}, ${x2 - 7} ${c}" marker-end="url(#arr${done ? 'd' : ''})"/>`; }
  const boxes = steps.map((f) => { const st = nodeState(p, f), [x, y] = pos[f.id];
    return `<button class="pnode ${st} ${S.node === f.id ? 'sel' : ''} ${pl?.status !== 'agreed' && st !== 'built' ? 'draft' : ''}" data-node="${f.id}" style="left:${x}px;top:${y}px;width:${BW}px;height:${BH}px"><span class="pt">${esc(f.title)}</span><span class="pd">${(() => { const ss = S.sessions.find((x) => x.id === f.sid && !x.archived); return st === 'built' ? '✓ ' + esc(f.def || f.done || '') : ss && (ss.verdict || ss.summary) ? esc(ss.verdict?.text || ss.summary) : f.done ? 'done when: ' + esc(f.done) : esc(f.def || ''); })()}</span><span class="ps">${NODE[st]}</span></button>`; }).join('');
  const f = steps.find((x) => x.id === S.node), st = f && nodeState(p, f), sess = f && S.sessions.find((x) => x.id === f.sid && !x.archived);
  const detail = f ? `<form class="pdetail" id="nodeF"><div class="spread"><span class="st ${st === 'built' || st === 'paused' ? 'idle' : st === 'ready' || st === 'waiting' ? 'stopped' : st}">${NODE[st]}</span><div class="row">
      ${st === 'ready' ? `<button type="button" class="btn small primary" data-run="${f.id}" ${pl?.status === 'agreed' ? '' : 'disabled title="Agree to the plan first"'}>Start this step in a worktree</button>` : ''}${st === 'waiting' ? `<span class="by">needs: ${(f.deps || []).map((d) => p.features.find((x) => x.id === d)).filter((d) => d && d.status !== 'implemented').map((d) => esc(d.title)).join('; ')}</span>` : ''}
      ${sess ? `<button type="button" class="btn small" data-sid="${sess.id}">Open its worktree</button>` : ''}${st !== 'built' ? `<button type="button" class="btn small" data-fset="${f.id}|implemented">Mark built</button>` : ''}<button type="button" class="btn small" data-unplan="${f.id}">Take out of plan</button></div></div>
      <label class="f"><span class="label">Step</span><input name="title" value="${esc(f.title)}"></label>
      <label class="f"><span class="label">What it is</span><textarea name="def" rows="2">${esc(f.def || '')}</textarea></label>
      <label class="f"><span class="label">Done when</span><textarea name="done" rows="2">${esc(f.done || '')}</textarea></label>
      <div class="f"><span class="label">Needs first</span><div class="row" style="margin-top:4px">${steps.filter((x) => x.id !== f.id).map((x) => `<label class="c chip"><input type="checkbox" name="dep" value="${x.id}" ${(f.deps || []).includes(x.id) ? 'checked' : ''}> ${esc(x.title.slice(0, 32))}</label>`).join('') || '<span class="dim">no other steps</span>'}</div></div>
      <div class="spread"><span class="by">${f.by === 'agent' ? 'drafted by an agent' : f.by || ''}</span><button class="btn small">Save step</button></div></form>` : `<p class="dim" style="padding:0 22px 6px">Select a step to read it, change it, or start it.</p>`;
  return head + `<div class="planwrap"><div class="plan" style="width:${W}px;height:${H}px"><svg width="${W}" height="${H}"><defs><marker id="arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto"><path d="M0 0 L8 4 L0 8 z" fill="rgba(130,200,220,.6)"/></marker><marker id="arrd" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto"><path d="M0 0 L8 4 L0 8 z" fill="#8fe3b6"/></marker></defs>${edges}</svg>${boxes}</div></div>${detail}`;
}
// everything in this project that is waiting on the person: computed from live state, plus what agents put on the list
function humanItems(p) {
  const out = [], ss = sessOf(p.id).filter((x) => !x.archived);
  if (p.plan && p.plan.status !== 'agreed' && p.features.some((f) => f.plan)) out.push({ kind: 'agree', text: `The plan (revision ${p.plan.rev}) is waiting for your agreement. No step can start until you agree.`, btn: '<button class="btn small primary" id="agree">Agree to this plan</button>' });
  for (const x of ss) {
    for (const pm of x.pending || []) { let cmd = pm.input; try { cmd = JSON.parse(pm.input).command || pm.input; } catch {}
      out.push({ kind: 'permission', sid: x.id, text: `${x.role === 'steward' ? 'The steward' : '“' + x.title + '”'} wants to use ${pm.tool}`, code: cmd, btn: `<button class="btn small primary" data-permit="${pm.id}|1|0">Allow once</button><button class="btn small" data-permit="${pm.id}|1|1">Always allow ${esc(pm.tool)} there</button><button class="btn small warn" data-permit="${pm.id}|0|0">Deny</button>` }); }
    if (x.status === 'review') out.push({ kind: 'review', sid: x.id, text: `“${x.title}” has changes ready for your review${x.verdict ? ' · ' + x.verdict.text : ''}`, btn: `<button class="btn small primary" data-sid="${x.id}">Review</button>` });
    else if (x.status === 'error') out.push({ kind: 'failed', sid: x.id, text: `“${x.title}” failed: ${(x.lastError || '').slice(0, 160)}`, btn: `<button class="btn small" data-sid="${x.id}">Open</button>` });
    else if (x.status === 'needs' && !(x.pending || []).length) out.push({ kind: 'stuck', sid: x.id, text: `“${x.title}”: ${x.needs || 'needs you'}`, btn: `<button class="btn small" data-sid="${x.id}">Open</button>` });
  }
  for (const h of (p.human || []).filter((h) => !h.resolved)) out.push({ kind: h.kind, id: h.id, sid: h.sid, text: h.text, by: h.by, ts: h.ts });
  return out;
}
function projectHtml(p) {
  const ss = sessOf(p.id).filter((x) => !x.archived), work = ss.filter((x) => x.role !== 'steward'), F = (st) => p.features.filter((f) => f.status === st && !(st === 'potential' && f.plan));
  const steps = p.features.filter((f) => f.plan), built = steps.filter((f) => f.status === 'implemented').length, items = humanItems(p), n = (st) => work.filter((x) => x.status === st).length;
  const lastBuilt = p.features.filter((f) => f.status === 'implemented').sort((a, b) => (b.updated || b.ts) - (a.updated || a.ts))[0];
  const by = (x) => `<span class="by">${x.by === 'jev' || x.by === 'local' ? `suggested by ${x.by}${x.prob ? ' ' + x.prob.toFixed(2) : ''}` : x.by === 'agent' ? 'from an agent' : x.by || ''}</span>`;
  const subs = (S.skills || []).filter((k) => k.type === 'subroutine'), spend = ss.reduce((a, x) => a + (x.cost || 0), 0);
  const status = `<div class="statusbar">
      <div class="sb wide"><span class="label">Plan${p.plan ? (p.plan.status === 'agreed' ? ' · agreed' : ' · draft') : ''}</span>${steps.length ? `<b>${built} of ${steps.length} steps built</b><div class="bar"><i style="width:${(built / steps.length) * 100}%;background:var(--green)"></i></div>` : '<b class="dim">no plan yet</b>'}</div>
      <div class="sb ${items.length ? 'amber' : ''}"><span class="label">Waiting on you</span><b>${items.length}</b></div>
      <div class="sb cyan"><span class="label">Working</span><b>${n('running')}</b></div>
      <div class="sb"><span class="label">To review</span><b style="${n('review') ? 'color:var(--violet)' : ''}">${n('review')}</b></div>
      <div class="sb"><span class="label">Built</span><b>${F('implemented').length}</b></div>
      <div class="sb" title="${S.config.billing === 'apiKey' ? 'Charged to the API key' : 'API-equivalent cost of usage; not a charge on your Claude login'}"><span class="label">${S.config.billing === 'apiKey' ? 'Spend' : 'Usage · API-equiv'}</span><b>${money(spend)}</b></div>
      <div class="sb wide"><span class="label">Latest result</span><b style="font:13px var(--sans)">${lastBuilt ? esc(lastBuilt.title) + ` <span class="by">${ago(lastBuilt.updated || lastBuilt.ts)} ago</span>` : '<span class="dim">nothing built yet</span>'}</b></div></div>`;
  const human = `<section class="human ${items.length ? 'on' : ''}"><div class="spread"><h2>Human items · ${items.length}</h2><span class="by">what this project needs from you, gathered by Helm and the steward</span></div>
    ${items.map((h) => `<div class="hitem ${h.kind}"><div class="spread" style="align-items:flex-start"><div><span class="tag ${h.kind === 'review' ? 'thread' : h.kind === 'failed' ? 'blocker' : h.kind === 'permission' || h.kind === 'agree' ? 'blocker' : 'pivot'}">${h.kind}</span> ${esc(h.text)}${h.code ? `<pre class="code" style="white-space:pre-wrap;overflow-wrap:anywhere;margin:6px 0 0">${esc(String(h.code).slice(0, 500))}</pre>` : ''}</div><div class="row" style="flex:none">${h.btn || ''}</div></div>
      ${h.id ? `<div class="inline"><input data-hans="${h.id}" placeholder="Your answer (goes to whoever asked)…"><button class="btn small primary" data-hres="${h.id}">Answer &amp; settle</button>${h.sid ? `<button class="btn small" data-sid="${h.sid}">Source</button>` : ''}</div><div class="by" style="margin-top:3px">${h.by === 'agent' ? 'asked by an agent' : 'added by you'} · ${when(h.ts)}</div>` : ''}</div>`).join('') || '<p class="dim" style="margin:6px 0 0">Nothing is waiting on you.</p>'}
    <form class="inline" id="addH"><input name="text" placeholder="Add an item for yourself…"></form></section>`;
  const feat = (f) => `<div class="item ${f.status}" id="f-${f.id}"><div>${esc(f.title)}</div>${f.def ? `<div class="d">${esc(f.def)}</div>` : ''}${f.why ? `<div class="d">↳ ${esc(f.why)}</div>` : ''}
      <div class="acts">${by(f)}${f.status === 'implemented' ? `<span class="by">${when(f.updated || f.ts)}</span>` : ''}${f.status === 'potential' && !f.plan ? `<button class="btn small" data-toplan="${f.id}">Add to plan</button><button class="btn small" data-dev="${f.id}">Develop outside plan</button>` : ''}${f.status !== 'implemented' ? `<button class="btn small" data-fdep="${f.id}" title="No longer wanted: keep it on record, off the board">Deprecate</button>` : ''}<button class="btn small" data-fdel="${f.id}" title="Delete for good">✕</button></div></div>`;
  const flight = (x) => `<div class="item ${x.status === 'review' ? 'review' : x.status === 'running' ? 'developing' : x.status === 'needs' || x.status === 'error' ? 'blocker' : ''}"><div class="spread"><span>${esc(x.title)}</span><span class="st ${stat(x)}">${WHY[stat(x)]}</span></div>
      <div class="d">${esc((x.verdict?.text ? x.verdict.text + ' · ' : '') + (x.needs || x.lastError || x.summary || x.lastText || 'no result yet').slice(0, 220))}</div>
      <div class="acts"><span class="by">${x.branch ? '⎇ ' + esc(x.branch.replace('helm/', '')) : 'in place'} · ${Object.keys(x.numstat || {}).length} files · ${money(x.cost)} · ${ago(x.updated)}${x.by === 'agent' ? ' · started by the steward' : ''}</span><button class="btn small" data-sid="${x.id}">Open</button></div></div>`;
  return `<div class="col board"><div class="scroll">
    <div class="phead" style="border:0"><div class="spread"><div class="row"><button class="btn small back" id="backT">←</button><h1>${esc(p.name)}</h1>${p.meta ? '<span class="chip">meta · Helm itself</span>' : ''}</div>
      <div class="row">${p.stewardOff ? '<button class="btn small" id="stewOn">Steward: off · turn on</button>' : '<button class="btn small primary jump" id="toStew">Steward ↓</button><button class="btn small" id="cleanup" title="The steward archives finished sessions, deprecates obsolete items and lists anything irreversible for you">Clean up</button>'}<span class="mono dim">${p.git ? 'git · worktrees' : 'no git · in place'}</span><button class="btn small" id="renP">Rename</button><button class="btn small warn" id="delP">Delete project</button></div></div>
      <details class="missionbox" ${p.mission ? '' : 'open'}><summary><span class="label">Mission</span> <span class="dim">${esc((p.mission || 'not written yet — your words; every session carries it').split('\n')[0].slice(0, 110))}</span></summary>
      <textarea class="mission" id="mission" placeholder="What is this project for? What must stay true? What is out of bounds?">${esc(p.mission)}</textarea></details></div>
    ${status}${human}
    ${planHtml(p)}
    <div class="ledger">
      <div><h3>Results · built ${F('implemented').length}</h3>${F('implemented').sort((a, b) => (b.updated || b.ts) - (a.updated || a.ts)).map(feat).join('') || '<p class="dim">Nothing recorded as built yet.</p>'}</div>
      <div><h3>In flight · ${work.length}</h3>${work.sort((a, b) => b.updated - a.updated).map(flight).join('') || '<p class="dim">No worktree sessions. The steward starts them, or pick “New worktree” in the chat box.</p>'}
        <h3 style="margin-top:18px">Blockers &amp; pivots</h3>${p.notes.filter((x) => !x.resolved).slice().reverse().map((x) => `<div class="item ${x.kind}"><div><span class="tag ${x.kind}">${x.kind}</span> ${esc(x.text)}</div><div class="acts">${by(x)}<span class="by">${when(x.ts)}</span>${x.sid ? `<button class="btn small" data-sid="${x.sid}">Source</button>` : ''}<button class="btn small" data-nres="${x.id}">Resolve</button></div></div>`).join('') || '<p class="dim">None open.</p>'}
        <form class="inline" id="addN"><select name="kind"><option>blocker</option><option>pivot</option></select><input name="text" placeholder="Note a blocker or pivot…"></form></div>
      <div><div class="spread"><h3>Next · ${F('potential').length}</h3><button class="btn small" id="rerank" ${p.reranking ? 'disabled' : ''}>${p.reranking ? 'Reordering…' : 'Reorder by model'}</button></div>
        ${p.rerankError ? `<p class="err">${esc(p.rerankError)}</p>` : p.rerankedAt ? `<p class="by">ordered ${when(p.rerankedAt)} against the mission</p>` : ''}
        ${F('potential').sort((a, b) => a.rank - b.rank).map(feat).join('') || '<p class="dim">No potential features yet.</p>'}
        <form class="inline" id="addF"><input name="title" placeholder="Add a potential feature…"></form>
        ${F('deprecated').length ? `<details style="margin-top:18px"><summary class="label" style="cursor:pointer">Deprecated · ${F('deprecated').length}</summary>${F('deprecated').map((f) => `<div class="item resolved"><div>${esc(f.title)}</div>${f.why ? `<div class="d">${esc(f.why)}</div>` : ''}<div class="acts"><span class="by">${f.deprecatedBy === 'agent' ? 'by the steward' : 'by you'} · ${when(f.deprecatedAt || f.updated)}</span><button class="btn small" data-frestore="${f.id}">Restore</button><button class="btn small" data-fdel="${f.id}">✕</button></div></div>`).join('')}</details>` : ''}
        ${p.threads.length ? `<h3 style="margin-top:18px">Threads · started, not continued</h3>` + p.threads.slice().reverse().map((t) => `<div class="item"><div>${esc(t.text)}</div><div class="acts">${by(t)}<span class="by">${when(t.ts)}</span><button class="btn small" data-sid="${t.sid}">Source</button><button class="btn small" data-tpro="${t.id}">Make potential</button><button class="btn small" data-tdel="${t.id}">✕</button></div></div>`).join('') : ''}</div>
    </div>
    <details class="setup"><summary class="label">Project setup · tagging, subroutines, steward</summary><div class="ledger">
      <div><h3>Step tagging</h3><p class="dim" style="font-size:12.5px">Classifies each step (feature, thread, blocker, pivot) and files confident ones here as suggestions. Jev sends the step's request and reply text to TypeSafe's cloud; local uses Ollama.</p>
        <select id="tagger" style="width:auto">${[['off', 'Off'], ['jev', 'Jev (cloud)'], ['local', 'Local model']].map(([v, n]) => `<option value="${v}" ${p.tagger === v ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      <div><h3>Subroutines</h3><p class="dim" style="font-size:12.5px">Skills of type <span class="mono">subroutine</span> run as fixed steps after any step that changes files, before the worktree is marked ready for review.</p>
        ${subs.map((k) => `<label class="c" title="${esc(k.description)}"><input type="checkbox" data-sub="${esc(k.name)}" ${p.subroutines.includes(k.name) ? 'checked' : ''}> ${esc(k.name)} <span class="by">${esc(k.scope)}</span></label>`).join('') || '<p class="dim">No subroutine skills found.</p>'}</div>
      <div><h3>Steward</h3><label class="c"><input type="checkbox" id="follow" ${p.follow === false ? '' : 'checked'}> Steward follows the worktrees</label><p class="dim" style="font-size:12.5px;margin-top:4px">When a session fails, gets stuck or has changes to review, Helm sends the steward a short digest so it can steer or escalate. Each digest is one steward turn.</p><p class="mono dim" style="overflow-wrap:anywhere">${esc(p.path)}</p></div></div></details>
  </div>${p.stewardOff ? composerHtml(p, null) : ''}</div>${p.stewardOff ? '' : stewardHtml(p)}`;
}
// the steward's chat, docked beside the board
function stewardHtml(p) {
  const st = S.sessions.find((x) => x.projectId === p.id && x.role === 'steward' && !x.archived);
  return `<aside class="steward"><div class="shead spread"><div class="row"><h2>◆ Steward</h2>${st ? `<span class="st ${stat(st)}">${WHY[stat(st)]}</span>` : ''}</div><div class="row">${st && (st.status === 'running' || st.pending?.length) ? `<button class="btn small warn" id="stewStop">Stop</button>` : ''}${st ? `<button class="btn small" data-sid="${st.id}" title="Open the steward's full session">Full view</button>` : ''}<button class="btn small" id="stewOff" title="Hide the steward for this project and stop its digests. Its history is kept.">Turn off</button></div></div>
    <div id="stew" class="stream" style="flex:1">${st ? '' : `<p class="dim">The steward is the one agent you talk to about ${esc(p.name)}. It runs the worktrees, keeps the plan and ledger, and gathers what needs you into Human items. You can still open any session and speak to it directly.</p><p class="dim">Say something below to start it.</p>`}</div>${composerHtml(p, null)}</aside>`;
}
const Stew = { sid: null, events: [], typing: '' };
async function loadStew(sid, force) {
  if (!sid) { Stew.sid = null; Stew.events = []; return; }
  if (Stew.sid === sid && !force) return fillStew();
  Stew.sid = sid; Stew.events = []; Stew.typing = '';
  const r = await api('sessions/' + sid); if (Stew.sid !== sid) return; Stew.events = r.events; fillStew(true);
}
function fillStew(bottom) {
  const el = $('#stew'), st = S.sessions.find((x) => x.id === Stew.sid); if (!el || !st) return;
  const results = {}; for (const e of Stew.events) { if (e.kind === 'tool_result') results[e.id] = e; if (e.kind === 'permit_answer') results['p' + e.id] = e; }
  const stick = bottom || el.scrollHeight - el.scrollTop - el.clientHeight < 160;
  el.innerHTML = Stew.events.filter((e) => !e.parent && e.kind !== 'step').map((e) => evHtml(e, results, st)).join('') + (Stew.typing ? `<div class="ev text">${md(Stew.typing)}</div>` : '') || '<p class="dim">No messages yet.</p>';
  if (stick) el.scrollTop = el.scrollHeight;
}
function composerHtml(p, s) {
  const d = LS('compose4') || {}, models = (S.models?.models || []).filter((m) => m.available && m.model);
  const pot = p ? p.features.filter((f) => f.status !== 'implemented') : [];
  const chips = s ? `<span class="by">to ${s.role === 'steward' ? 'the steward' : 'this worktree'} · ${esc(s.harness)}/${esc(s.model || s.modelFull || 'default')}${s.imported && s.forkOnResume ? ' · continues as a fork of the imported session' : ''}</span><select id="sPerm" title="Permissions for this session's next turns">${PERMS.map(([v, n]) => `<option value="${v}" ${(s.perm === 'default' ? 'manual' : s.perm) === v ? 'selected' : ''}>${n}</option>`).join('')}</select><input id="cBudget" type="number" min="0" step="0.5" placeholder="$ cap" value="${s.budget || ''}" title="Optional spend cap per turn (USD)">`
    : `<select id="cTarget" title="Where this goes">${p.stewardOff ? '' : '<option value="steward">Steward</option>'}${p.git ? `<option value="worktree" ${d.target === 'worktree' ? 'selected' : ''}>New worktree</option>` : ''}<option value="inplace" ${d.target === 'inplace' ? 'selected' : ''}>New session in place</option></select>
      <select id="cModel" title="Model">${models.map((m) => `<option value="${esc(m.harness + '|' + m.model + '|' + (m.host || ''))}" ${(d.model || 'claude|' + S.config.defaultModel + '|') === m.harness + '|' + m.model + '|' + (m.host || '') ? 'selected' : ''}>${esc(m.label)}${m.tools ? '' : ' · chat only'}</option>`).join('')}</select>
      <select id="cPerm" title="Permissions">${PERMS.map(([v, n]) => `<option value="${v}" ${(d.perm || S.config.defaultPerm) === v ? 'selected' : ''}>${n}</option>`).join('')}</select>
      ${pot.length ? `<select id="cFeature" title="Tie this worktree to a feature"><option value="">No feature</option>${pot.map((f) => `<option value="${f.id}" ${S.devFeature === f.id ? 'selected' : ''}>↳ ${esc(f.title.slice(0, 40))}</option>`).join('')}</select>` : ''}
      ${S.packs.length ? `<details><summary>Packs${(d.packs || []).length ? ' · ' + d.packs.length : ''}</summary><div>${S.packs.map((k) => `<label class="c"><input type="checkbox" class="cPack" value="${k.id}" ${(d.packs || []).includes(k.id) ? 'checked' : ''}> ${esc(k.name)}</label>`).join('')}</div></details>` : ''}
      <input id="cBudget" type="number" min="0" step="0.5" placeholder="$ cap" value="${d.budget || ''}" title="Optional spend cap per turn (USD)">
      <button type="button" class="qa" data-qa="Draft the process plan for this project from its mission and what already exists. Do not start any work. Stop when the draft is recorded and tell me what you need me to decide.|steward">Draft plan</button>
      <button type="button" class="qa" data-qa="Survey this project: read the code and docs, then record what is built, what is in development, potential features and blockers in the ledger.|steward">Survey project</button>
      <button type="button" class="qa" data-qa="What is ready for my review, what is blocked, and what is drifting from the mission? Be brief.|steward">Status</button>
      <button type="button" class="qa" data-qa="Propose the next three features that best advance the mission and record them as potential features with one-line definitions.|steward">Propose next</button>`;
  return `<form class="composer" id="composer" style="border-top:1px solid var(--line)"><span class="to" id="cTo">${s ? `typing to ${s.role === 'steward' ? 'the steward of' : 'worktree “' + esc(s.title.slice(0, 40)) + '” in'} ${esc(p?.name || '')}` : `typing to ${esc(p.name)}`}</span><div class="chips">${chips}</div><div class="box"><textarea id="prompt" rows="2" placeholder="${s ? (s.status === 'running' ? 'Queue a follow-up…' : 'Message this session…') : (p.stewardOff ? 'Describe what you want. It starts a new session.' : 'Talk to the steward, or pick another target to start a session yourself.')}  (⌘↵)">${esc(S.draft)}</textarea><button class="btn primary">Send</button></div></form>`;
}

// ---------- session ----------
async function openSession(sid) {
  const s = S.sessions.find((x) => x.id === sid); if (!s) return;
  S.sel = sid; S.pid = s.projectId; LS('pid', S.pid); S.view = 'projects'; S.picked = true; S.typing = ''; S.events = []; S.draft = '';
  render();
  const r = await api('sessions/' + sid); if (S.sel !== sid) return;
  S.events = r.events; fillSess(r.session);
}
function sessHtml(s) {
  const p = proj(s.projectId), f = p?.features.find((x) => x.id === s.featureId);
  const tabs = [['convo', 'Convo'], ['steps', 'Steps'], ['swarm', `Swarm${s.agents ? ' · ' + s.agents : ''}`], ['changes', 'Changes'], ['used', 'Used']];
  return `<section class="col"><header class="phead">
    <div class="spread"><div class="row"><button class="btn small back" id="backP">←</button><h2>${s.role === 'steward' ? '◆ ' : ''}${esc(s.title)}</h2></div>
      <div class="row"><span class="st ${stat(s)}">${WHY[stat(s)]}</span>${s.status === 'running' || s.status === 'needs' && s.pending?.length ? '<button class="btn small warn" id="stop">Stop</button>' : ''}<button class="btn small" id="arc">${s.archived ? 'Restore' : 'Archive'}</button><button class="btn small" id="close" title="Back to project">✕</button></div></div>
    <div class="mono dim" style="margin-top:4px">${esc(p?.name || '?')}${s.branch ? ' · ⎇ ' + esc(s.branch) : ' · in place'} · ${esc(s.harness)}/${esc(s.model || s.modelFull || 'default')} · ${esc(s.perm)} · ${s.billedTo === 'apiKey' ? 'API key' : s.billedTo === 'login' ? 'Claude login' : 'billing unknown'} · ${money(s.cost)}${s.budget ? ' / cap ' + money(s.budget) : ''}${f ? ' · feature: ' + esc(f.title) : ''}${s.parentId ? ' · child of ' + esc(S.sessions.find((x) => x.id === s.parentId)?.title || '?') : ''}</div>
    ${s.verdict ? `<div style="margin-top:6px"><span class="chip" style="border-color:${s.verdict.pass ? 'var(--green)' : 'var(--coral)'}">${esc(s.verdict.text)}</span></div>` : ''}
    <div class="spread" style="margin:10px 0"><div class="seg">${tabs.map(([k, n]) => `<button data-tab="${k}" class="${S.tab === k ? 'on' : ''}">${n}</button>`).join('')}</div></div>
  </header><div id="body" class="${S.tab === 'convo' ? 'stream' : 'tree'}" style="flex:1"></div>${composerHtml(p, s)}</section>`;
}
// ---------- Markdown: headings, lists, task lists, tables, quotes, callouts, highlights, fenced code with colour ----------
const isPath = (c) => /^[~.\w@\/-]*[\w-]+\.[A-Za-z0-9]{1,8}(:\d+)?$/.test(c) && /[\/.]/.test(c) && !/^\d+(\.\d+)*$/.test(c) || /^[~.]?\/[\w.@\/-]+$/.test(c);
function inline(t) { // t is already escaped
  const keep = []; // protect code spans from the other rules
  t = t.replace(/`([^`\n]+)`/g, (m, c) => { keep.push(isPath(c) ? `<code class="flink" data-file="${c}" title="Open in preview">${c}</code>` : `<code>${c}</code>`); return `\u0000${keep.length - 1}\u0000`; });
  t = t.replace(/==([^=\n]+)==/g, '<mark>$1</mark>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])\*([^*\s][^*\n]*)\*(?=[\s).,;:!?]|$)/g, '$1<i>$2</i>').replace(/~~([^~\n]+)~~/g, '<s>$1</s>')
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, a, u) => (/^https?:/.test(u) ? `<a href="${u}" target="_blank" rel="noopener">${a}</a>` : `<a class="flink" data-file="${u}" title="Open in preview">${a}</a>`))
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  return t.replace(/\u0000(\d+)\u0000/g, (m, n) => keep[n]);
}
const KW = /\b(const|let|var|function|return|if|else|elif|for|while|import|from|export|default|class|def|async|await|try|catch|except|finally|raise|throw|new|in|of|not|and|or|None|True|False|null|true|false|undefined|fn|pub|struct|impl|use|match|type|interface|extends|public|private|static|void|then|fi|do|done|case|esac|switch|break|continue|yield|with|as|lambda|self|this)\b/;
function highlight(code, lang) {
  lang = (lang || '').toLowerCase();
  if (lang === 'diff' || lang === 'patch') return code.split('\n').map((l) => `<span class="${l.startsWith('+') ? 'hl-add' : l.startsWith('-') ? 'hl-del' : l.startsWith('@@') ? 'hl-key' : ''}">${esc(l) || ' '}</span>`).join('\n');
  if (!lang || /^(text|txt|plain|md|markdown|output|console|log)$/.test(lang)) return esc(code);
  const hash = /^(py|python|sh|bash|zsh|shell|yaml|yml|toml|rb|ruby|r|makefile|dockerfile|ini|conf)$/.test(lang), slash = !hash && !/^(html|xml|css|json)$/.test(lang);
  const re = new RegExp([hash ? '(#[^\\n]*)' : slash ? '(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)' : '(<!--[\\s\\S]*?-->)', '("(?:[^"\\\\\\n]|\\\\.)*"|\'(?:[^\'\\\\\\n]|\\\\.)*\'|`(?:[^`\\\\]|\\\\.)*`)', '\\b(\\d+(?:\\.\\d+)?)\\b', KW.source].join('|'), 'g');
  let out = '', last = 0, m;
  while ((m = re.exec(code))) { out += esc(code.slice(last, m.index)) + `<span class="${m[1] ? 'hl-com' : m[2] ? 'hl-str' : m[3] ? 'hl-num' : 'hl-key'}">${esc(m[0])}</span>`; last = m.index + m[0].length; if (!m[0].length) re.lastIndex++; }
  return out + esc(code.slice(last));
}
const codeBlock = (code, lang) => `<div class="cb"><div class="cbh"><span>${esc(lang || 'text')}</span><button type="button" class="copy" title="Copy">copy</button></div><pre>${highlight(code, lang)}</pre></div>`;
function listHtml(items) {
  let h = ''; const stack = [];
  for (const it of items) {
    while (stack.length && it.ind < stack.at(-1).ind) h += `</li></${stack.pop().tag}>`;
    if (!stack.length || it.ind > stack.at(-1).ind) { const tag = it.ord ? 'ol' : 'ul'; h += `<${tag}>`; stack.push({ ind: it.ind, tag }); } else h += '</li>';
    const tk = it.t.match(/^\[([ xX])\]\s+(.*)$/);
    h += tk ? `<li class="task"><input type="checkbox" disabled ${tk[1] !== ' ' ? 'checked' : ''}> ${inline(esc(tk[2]))}` : `<li>${inline(esc(it.t))}`;
  }
  while (stack.length) h += `</li></${stack.pop().tag}>`;
  return h;
}
const CALLOUT = { note: 'Note', info: 'Note', tip: 'Tip', done: 'Done', success: 'Done', warning: 'Warning', caution: 'Warning', danger: 'Danger', error: 'Danger', question: 'Question', important: 'Important' };
function md(src) {
  const out = [], L = String(src ?? '').replace(/\r/g, '').split('\n'), LI = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/; let i = 0, m;
  const blockStart = (l) => /^```/.test(l) || /^#{1,6}\s/.test(l) || /^>/.test(l) || LI.test(l) || /^(-{3,}|\*{3,})\s*$/.test(l) || /^\s*\|.*\|\s*$/.test(l);
  while (i < L.length) {
    const l = L[i];
    if (/^```/.test(l)) { const lang = l.slice(3).trim().split(/\s/)[0], buf = []; i++; while (i < L.length && !/^```/.test(L[i])) buf.push(L[i++]); i++; out.push(codeBlock(buf.join('\n'), lang)); continue; }
    if (!l.trim()) { i++; continue; }
    if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { out.push(`<div class="mh h${m[1].length}">${inline(esc(m[2]))}</div>`); i++; continue; }
    if (/^(-{3,}|\*{3,})\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
    if (/^>/.test(l)) { const buf = []; while (i < L.length && /^>/.test(L[i])) buf.push(L[i++].replace(/^>\s?/, '')); const c = buf[0].match(/^\[!(\w+)\]\s*(.*)$/), k = c && c[1].toLowerCase();
      out.push(c ? `<div class="callout ${CALLOUT[k] ? CALLOUT[k].toLowerCase() : 'note'}"><div class="ct">${esc(c[2] || CALLOUT[k] || c[1])}</div>${md(buf.slice(1).join('\n'))}</div>` : `<blockquote>${md(buf.join('\n'))}</blockquote>`); continue; }
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(L[i + 1] || '') && /-/.test(L[i + 1])) {
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()), head = cells(l); i += 2; const rows = [];
      while (i < L.length && /^\s*\|.*\|\s*$/.test(L[i])) rows.push(cells(L[i++]));
      out.push(`<div class="tw"><table class="mt"><tr>${head.map((c) => `<th>${inline(esc(c))}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(esc(c))}</td>`).join('')}</tr>`).join('')}</table></div>`); continue; }
    if (LI.test(l)) { const items = []; while (i < L.length) { const lm = L[i].match(LI); if (lm) items.push({ ind: lm[1].length, ord: /\d/.test(lm[2]), t: lm[3] }); else if (items.length && /^\s{2,}\S/.test(L[i])) items.at(-1).t += ' ' + L[i].trim(); else break; i++; } out.push(listHtml(items)); continue; }
    const buf = [l]; i++; while (i < L.length && L[i].trim() && !blockStart(L[i])) buf.push(L[i++]);
    out.push(`<p>${inline(esc(buf.join('\n'))).replace(/\n/g, '<br>')}</p>`);
  }
  return out.join('');
}
// A reply that ends with the standard report is shown as body + a three-part card.
function replyHtml(text) {
  const m = String(text).match(/^([\s\S]*?)(?:^|\n)#{1,4}\s*Key summary\s*\n([\s\S]*?)\n#{1,4}\s*What changed\s*\n([\s\S]*?)\n#{1,4}\s*What I need from you\s*\n([\s\S]*?)(\nVERDICT:[^\n]*)?\s*$/i);
  if (!m) return md(text);
  const none = /^\W*(nothing|none|n\/a)\b/i.test(m[4].trim()) || !m[4].trim();
  return (m[1].trim() ? md(m[1]) : '') + `<div class="report"><div class="rsec"><div class="label">Key summary</div>${md(m[2])}</div><div class="rsec"><div class="label">What changed</div>${md(m[3])}</div><div class="rsec need ${none ? 'none' : ''}"><div class="label">What I need from you</div>${none ? '<p class="dim">Nothing.</p>' : md(m[4])}</div>${m[5] ? `<div class="rsec"><span class="chip">${esc(m[5].trim())}</span></div>` : ''}</div>`;
}
const filesHtml = (fs) => fs.map((x) => `<span>${x.isNew ? '＋' : x.reverted ? '↩' : '~'} <a class="flink" data-file="${esc(x.f)}" title="Open in preview">${esc(x.f)}</a> <span class="a">+${Math.max(x.add, 0)}</span> <span class="dl">−${Math.max(x.del, 0)}</span></span>`).join('');
const tagsHtml = (e) => (e.tags || []).map((t) => `<span class="tag ${t}" title="${e.taggedBy} ${e.probs?.[t]?.toFixed(2)}">${t} ${e.probs?.[t]?.toFixed(2) || ''}</span>`).join(' ');
function evHtml(e, results, s) {
  if (e.kind === 'user' && e.origin === 'helm') return `<details class="ev note"><summary style="cursor:pointer">◇ ${esc(e.text.split('\n')[0].replace(/[\[\]]/g, ''))} · ${when(e.ts)}</summary><div style="white-space:pre-wrap;margin-top:4px">${esc(e.text)}</div></details>`;
  if (e.kind === 'user') return `<div class="ev user">${e.origin === 'agent' ? '<span class="by">from another session</span><br>' : ''}${esc(e.text)}</div>`;
  if (e.kind === 'queued') return `<div class="ev queued">queued: ${esc(e.text.slice(0, 80))}</div>`;
  if (e.kind === 'text') return `<div class="ev text">${replyHtml(e.text)}</div>`;
  if (e.kind === 'error') return `<div class="ev error">${esc(e.text)}</div>`;
  if (e.kind === 'subroutine') return `<div class="ev sub">▸ subroutine · ${esc(e.name)}</div>`;
  if (e.kind === 'spawned') return `<div class="ev note">⑂ started child session <button class="btn small" data-sid="${e.child}">${esc(e.title)}</button></div>`;
  if (e.kind === 'reviewed') return `<div class="ev note">✓ marked reviewed ${when(e.ts)}</div>`;
  if (e.kind === 'step') return `<div class="ev step"><span>step ${e.n}${e.origin === 'subroutine' ? ' · subroutine' : ''}</span>${e.files?.length ? filesHtml(e.files) : '<span>no file changes</span>'}${tagsHtml(e)}${e.tagError ? `<span title="${esc(e.tagError)}">tagging failed</span>` : ''}</div>`;
  if (e.kind === 'permit' && e.auto) return `<div class="ev note">✓ ${esc(e.tool)} allowed by your always-allowed list</div>`;
  if (e.kind === 'permit') { const open = s.pending?.some((x) => x.id === e.id), ans = results['p' + e.id];
    return `<div class="ev permit"><div class="spread"><b>Permission: ${esc(e.tool)}</b><span class="by">${e.auto ? 'allowed by your always-allowed list' : ans ? (ans.allow ? 'allowed' : 'denied') : open ? 'waiting for you' : 'closed'}</span></div><pre>${esc(e.input)}</pre>${open ? `<div class="row"><button class="btn small primary" data-permit="${e.id}|1|0">Allow once</button><button class="btn small" data-permit="${e.id}|1|1">Always allow ${esc(e.tool)} here</button><button class="btn small warn" data-permit="${e.id}|0|0">Deny</button></div>` : ''}</div>`; }
  if (e.kind === 'result') return e.denials?.length ? `<div class="ev note">blocked: ${esc(e.denials.join(', '))}</div>` : '';
  if (e.kind === 'tool') {
    const r = results[e.id], inp = typeof e.input === 'string' ? e.input : JSON.stringify(e.input, null, 1);
    const one = e.sub ? (e.input?.description || e.input?.subagent_type || '') : inp.replace(/\s+/g, ' ').slice(0, 110);
    return `<details class="ev tool ${r?.error ? 'fail' : ''}"><summary><b>${e.sub ? '◈ agent' : esc(e.name)}</b> ${esc(one)} ${r ? (r.error ? '✕' : '✓') : '…'}${e.path ? ` <a class="flink" data-file="${esc(e.path)}" title="Open in preview">open</a>` : ''}</summary><pre>${esc(inp)}</pre>${r ? `<pre>${esc(r.text)}</pre>` : ''}</details>`;
  }
  return '';
}
function fillSess(s) {
  const body = $('#body'); if (!body || !s) return;
  const results = {}; for (const e of S.events) { if (e.kind === 'tool_result') results[e.id] = e; if (e.kind === 'permit_answer') results['p' + e.id] = e; }
  const p = proj(s.projectId);
  const banner = s.status === 'review' ? `<div class="banner"><span><b style="color:var(--violet)">Ready for review.</b> ${Object.keys(s.numstat || {}).length} files changed against base${s.verdict ? ' · ' + esc(s.verdict.text) : ''}.</span><span class="row"><button class="btn small" data-tab="changes">See changes</button><button class="btn small primary" id="rev">Mark reviewed</button>${s.featureId ? '<button class="btn small" id="revF">Reviewed &amp; feature built</button>' : ''}</span></div>` : '';
  if (S.tab === 'convo') {
    const stick = body.scrollHeight - body.scrollTop - body.clientHeight < 140;
    body.innerHTML = (S.events.filter((e) => !e.parent).map((e) => evHtml(e, results, s)).join('') + (S.typing ? `<div class="ev text">${md(S.typing)}</div>` : '') || '<p class="dim">No turns yet. Type below.</p>') + banner;
    if (stick) body.scrollTop = body.scrollHeight;
  } else if (S.tab === 'steps') {
    const steps = S.events.filter((e) => e.kind === 'step'), threads = (p?.threads || []).filter((t) => t.sid === s.id);
    body.innerHTML = banner + `<p class="dim" style="margin:10px 0">One card per step: what was asked, what changed in the worktree, and how the step was tagged.</p>` +
      (steps.map((e) => `<div class="stepcard"><div class="spread"><span class="label">Step ${e.n}${e.origin === 'subroutine' ? ' · subroutine' : e.origin === 'agent' ? ' · from another session' : ''} · ${when(e.ts)}</span><span>${tagsHtml(e)}</span></div>
        <div style="margin-top:4px">${esc(e.prompt)}</div>${e.summary ? `<div class="dim" style="font-size:12.5px;margin-top:2px">→ ${esc(e.summary)}</div>` : ''}
        <div class="files">${e.files?.length ? e.files.map((x) => `<div>${filesHtml([x])}</div>`).join('') : '<span class="dim">no file changes</span>'}</div></div>`).join('') || (s.imported ? '<p class="dim">Imported sessions have no step records; steps are recorded from the first turn you run here.</p>' : '<p class="dim">No completed steps yet.</p>')) +
      `<h3 style="margin:18px 0 8px">Threads started here, not continued</h3>` + (threads.map((t) => `<div class="item"><div>${esc(t.text)}</div><div class="acts"><span class="by">step ${t.step} · ${when(t.ts)} · ${t.by} ${t.prob?.toFixed(2) || ''}</span><button class="btn small" data-tpro="${t.id}">Make potential feature</button></div></div>`).join('') || '<p class="dim">None caught.</p>');
  } else if (S.tab === 'swarm') {
    const kids = (pid) => S.events.filter((e) => e.parent === pid), subs = S.events.filter((e) => e.kind === 'tool' && e.sub && !e.parent), children = S.sessions.filter((x) => x.parentId === s.id);
    const node = (a, depth) => { const k = kids(a.id), r = results[a.id], tools = k.filter((e) => e.kind === 'tool'), last = k.at(-1);
      return `<div class="agent" style="margin-left:${depth * 22}px"><div class="spread"><b>${esc(a.input?.description || 'subagent')}</b><span class="st ${r ? (r.error ? 'error' : 'idle') : s.status === 'running' ? 'running' : 'stopped'}">${r ? (r.error ? 'failed' : 'returned') : s.status === 'running' ? 'working' : 'no result'}</span></div>
        <div class="mono dim">${esc(a.input?.subagent_type || 'general')}${a.input?.model ? ' · ' + esc(a.input.model) : ''} · ${tools.length} tool calls · started ${when(a.ts)}${last ? ' · last: ' + esc(last.name || last.kind) : ''}</div>
        <details><summary class="label" style="cursor:pointer;margin-top:6px">Brief &amp; report</summary><pre class="code" style="white-space:pre-wrap">${esc(a.input?.prompt || '')}</pre>${r ? `<pre class="code" style="white-space:pre-wrap">${esc(r.text)}</pre>` : ''}</details></div>` + k.filter((e) => e.kind === 'tool' && e.sub).map((c) => node(c, depth + 1)).join(''); };
    body.innerHTML = `<div class="label" style="margin-bottom:8px">Child sessions it started (own worktrees)</div>` + (children.map((c) => `<div class="agent"><div class="spread"><button class="btn small" data-sid="${c.id}">${esc(c.title)}</button><span class="st ${stat(c)}">${WHY[stat(c)]}</span></div><div class="mono dim">${c.branch ? '⎇ ' + esc(c.branch) + ' · ' : ''}started ${when(c.created)} · ${money(c.cost)}${c.summary ? ' · ' + esc(c.summary.slice(0, 120)) : ''}</div></div>`).join('') || '<p class="dim">None. Any session can start one with <span class="mono">helmctl spawn</span>.</p>') +
      `<div class="label" style="margin:16px 0 8px">Subagents inside this session</div>` + (subs.map((a) => node(a, 0)).join('') || '<p class="dim">None.</p>');
  } else if (S.tab === 'used') {
    const tools = S.events.filter((e) => e.kind === 'tool'), root = S.knowledgeRoot || '\u0000', packPaths = S.packs.filter((k) => (s.packs || []).includes(k.id)).flatMap((k) => k.paths.map((x) => x.replace(/^~/, '')));
    const reads = [...new Set(tools.filter((e) => e.path && /^(Read|Grep|Glob)$/.test(e.name)).map((e) => e.path))];
    const kn = reads.filter((f) => f.startsWith(root) || packPaths.some((x) => f.endsWith(x) || f.includes(x)));
    const bash = tools.filter((e) => e.name === 'Bash' && typeof e.input === 'string' && e.input.includes(root)).length;
    const skills = Object.entries(s.skills || {}), subsRun = S.events.filter((e) => e.kind === 'subroutine'), counts = Object.entries(s.tools || {}).sort((a, b) => b[1] - a[1]);
    const sec = (t, h) => `<div class="panel" style="margin-bottom:12px"><div class="label" style="margin-bottom:6px">${t}</div>${h}</div>`;
    body.innerHTML = sec('Mission carried', p?.mission ? `<div style="white-space:pre-wrap">${esc(p.mission)}</div>` : '<span class="dim">This project has no mission written yet.</span>') +
      sec('Knowledge read', (kn.map((f) => `<div class="mono" style="overflow-wrap:anywhere"><a class="flink" data-file="${esc(f)}">${esc(f.replace(root, '…'))}</a></div>`).join('') || '<span class="dim">No file in the shared folders or packs was opened with a read tool.</span>') + (bash ? `<div class="by" style="margin-top:4px">plus ${bash} shell command(s) touching the shared folder</div>` : '')) +
      sec('Packs attached', S.packs.filter((k) => (s.packs || []).includes(k.id)).map((k) => `<span class="chip">${esc(k.name)}</span>`).join(' ') || '<span class="dim">None.</span>') +
      sec('Skills fired', skills.map(([k, n]) => `<span class="chip">${esc(k)} × ${n}</span>`).join(' ') || '<span class="dim">None.</span>') +
      sec('Subroutines run', subsRun.map((e) => `<span class="chip">${esc(e.name)} · ${when(e.ts)}</span>`).join(' ') || '<span class="dim">None.</span>') +
      sec('Other files read', `<div class="mono dim" style="overflow-wrap:anywhere">${reads.filter((f) => !kn.includes(f)).slice(0, 40).map((f) => `<a class="flink" data-file="${esc(f)}">${esc(f)}</a>`).join('<br>') || '—'}</div>`) +
      sec('Tools', counts.map(([k, n]) => `<span class="chip">${esc(k)} × ${n}</span>`).join(' ') || '<span class="dim">None.</span>');
  } else {
    body.innerHTML = '<p class="dim">Reading worktree…</p>';
    api(`sessions/${s.id}/git`).then((g) => { if (S.tab !== 'changes' || S.sel !== s.id) return;
      if (g.missing) return (body.innerHTML = '<p class="dim">Working folder no longer exists (worktree removed).</p>');
      if (!g.git) return (body.innerHTML = '<p class="dim">Not a git folder — this session works in place, so there is no diff to show.</p>');
      const col = (l) => (l.startsWith('+') && !l.startsWith('+++') ? 'a' : l.startsWith('-') && !l.startsWith('---') ? 'd' : l.startsWith('@@') || l.startsWith('diff ') ? 'h' : '');
      body.innerHTML = banner + `<div class="mono" style="margin:10px 0">⎇ ${esc(g.branch)}<br><span class="dim">${esc(s.cwd)}</span></div>${g.commits ? `<div class="label">Commits on this branch</div><pre class="code">${esc(g.commits)}</pre>` : ''}
        <div class="label">Uncommitted</div><pre class="code">${esc(g.status || 'clean')}</pre>${g.stat ? `<div class="label">Diff against base</div><pre class="code">${esc(g.stat)}</pre><div class="diff">${g.diff.split('\n').map((l) => `<div class="${col(l)}">${esc(l) || ' '}</div>`).join('')}</div>` : ''}`; });
  }
}

// ---------- centre: events ----------
main.addEventListener('click', async (e) => {
  const t = e.target, p = proj(S.pid), s = cur(), on = (sel) => t.closest(sel);
  let b;
  if ((b = on('[data-tab]'))) { S.tab = b.dataset.tab; return render(); }
  if ((b = on('[data-sid]'))) return openSession(b.dataset.sid);
  if ((b = on('[data-permit]'))) { const [id, allow, always] = b.dataset.permit.split('|'); b.parentElement.querySelectorAll('button').forEach((x) => (x.disabled = true)); return api('permits/' + id, { allow: allow === '1', always: always === '1' }); }
  if ((b = on('[data-qa]'))) { const [text, target] = b.dataset.qa.split('|'); $('#prompt').value = text; S.draft = text; if ($('#cTarget')) $('#cTarget').value = target; composerTo(); return $('#prompt').focus(); }
  if (t.id === 'addP') return addProject();
  if (t.id === 'backT') { S.picked = false; return render(); }
  if (s) {
    if (t.id === 'stop') return api(`sessions/${s.id}/stop`, {});
    if (t.id === 'rev' || t.id === 'revF') return api(`sessions/${s.id}/reviewed`, { implemented: t.id === 'revF' });
    if (t.id === 'close' || t.id === 'backP') { S.sel = null; return render(); }
    if (t.id === 'arc') { if (s.archived) return api(`sessions/${s.id}/update`, { archived: false });
      const rm = s.worktree && !s.imported && confirm('Also remove this worktree folder? The branch is kept; git refuses if there are uncommitted changes.\n\nOK = archive and remove worktree · Cancel = archive only');
      await api(`sessions/${s.id}/archive`, { removeWorktree: !!rm }); S.sel = null; return render(); }
  }
  if (!p) return;
  if ((b = on('[data-dev]'))) { const f = p.features.find((x) => x.id === b.dataset.dev); S.devFeature = f.id; S.sel = null; S.draft = `Implement: ${f.title}${f.def ? '\n' + f.def : ''}`; render(); return $('#prompt')?.focus(); }
  if ((b = on('[data-fset]'))) { const [id, status] = b.dataset.fset.split('|'); return api(`projects/${p.id}/features`, { id, status }); }
  if ((b = on('[data-fdel]'))) return api(`projects/${p.id}/features/${b.dataset.fdel}`, undefined, 'DELETE');
  if ((b = on('[data-nres]'))) return api(`projects/${p.id}/notes`, { id: b.dataset.nres, resolved: true });
  if ((b = on('[data-tpro]'))) return api(`projects/${p.id}/threads`, { id: b.dataset.tpro, promote: true });
  if ((b = on('[data-tdel]'))) return api(`projects/${p.id}/threads`, { id: b.dataset.tdel });
  if ((b = on('[data-node]'))) { S.node = S.node === b.dataset.node ? null : b.dataset.node; return render(); }
  if (t.id === 'agree') return api(`projects/${p.id}/plan`, { action: 'agree' });
  if ((b = on('[data-hres]'))) { const inp = main.querySelector(`[data-hans="${b.dataset.hres}"]`); return api(`projects/${p.id}/human`, { id: b.dataset.hres, resolved: true, answer: inp?.value || '' }).then(() => { if (inp) inp.blur(); soft(); }); }
  if (t.id === 'stewOff') return api(`projects/${p.id}/update`, { stewardOff: true });
  if (t.id === 'stewOn') return api(`projects/${p.id}/update`, { stewardOff: false });
  if (t.id === 'cleanup') { if (!confirm(`Ask the steward to clean up "${p.name}"?\n\nIt archives finished or abandoned sessions, deprecates obsolete features and plan steps, and resolves stale blockers. All of that can be undone. Anything that cannot be undone (deleting worktrees or branches) it lists under Human items for you.`)) return; const r = await api(`projects/${p.id}/cleanup`, {}); return loadStew(r.id, true); }
  if ((b = on('[data-frestore]'))) { const f = p.features.find((x) => x.id === b.dataset.frestore); return api(`projects/${p.id}/features`, { id: f.id, status: f.wasStatus && f.wasStatus !== 'deprecated' ? f.wasStatus : 'potential' }); }
  if ((b = on('[data-fdep]'))) { const why = prompt('Why is this no longer wanted? (optional)', ''); if (why === null) return; return api(`projects/${p.id}/features`, { id: b.dataset.fdep, status: 'deprecated', why: why.trim() || undefined, by: 'user' }); }
  if (t.id === 'toStew') return $('.steward')?.scrollIntoView({ behavior: 'smooth' });
  if (t.id === 'stewStop' && Stew.sid) return api(`sessions/${Stew.sid}/stop`, {});
  if (t.id === 'draftPlan') { $('#prompt').value = p.plan ? 'Revise the process plan: ' : 'Draft the process plan for this project from its mission and what already exists. Do not start any work. Stop when the draft is recorded and tell me what you need me to decide.'; if ($('#cTarget')) $('#cTarget').value = 'steward'; composerTo(); return $('#prompt').focus(); }
  if ((b = on('[data-unplan]'))) { S.node = null; return api(`projects/${p.id}/plan`, { action: 'unplan', id: b.dataset.unplan }); }
  if ((b = on('[data-toplan]'))) { if (!p.plan) await api(`projects/${p.id}/plan`, { action: 'start', summary: '', by: 'user' }); S.node = b.dataset.toplan; return api(`projects/${p.id}/features`, { id: b.dataset.toplan, plan: true }); }
  if ((b = on('[data-run]'))) { const f = p.features.find((x) => x.id === b.dataset.run), [harness, model, host] = ($('#cModel')?.value || 'claude||').split('|');
    const s2 = await api('sessions', { projectId: p.id, featureId: f.id, title: f.title, harness, model, host: host || null, perm: $('#cPerm')?.value, budget: Number($('#cBudget')?.value) || 0, worktree: p.git, prompt: `Carry out this step of the agreed plan.\n\nStep: ${f.title}\n${f.def || ''}\n\nDone when: ${f.done || '(not stated)'}` }); return openSession(s2.id); }
  if (t.id === 'rerank') return api(`projects/${p.id}/rerank`, {});
  if (t.id === 'renP') { const n = prompt('Project name (the folder on disk keeps its name)', p.name); if (n?.trim()) return api(`projects/${p.id}/update`, { name: n.trim() }); return; }
  if (t.id === 'delP') return del('projects', p.id);
});
main.addEventListener('change', (e) => {
  const p = proj(S.pid), t = e.target; if (!p) return;
  if (t.id === 'mission') return api(`projects/${p.id}/update`, { mission: t.value });
  if (t.id === 'planSum') return api(`projects/${p.id}/plan`, { action: 'summary', summary: t.value });
  if (t.id === 'tagger') return api(`projects/${p.id}/update`, { tagger: t.value });
  if (t.id === 'follow') return api(`projects/${p.id}/update`, { follow: t.checked });
  if (t.dataset.sub) return api(`projects/${p.id}/update`, { subroutines: [...main.querySelectorAll('[data-sub]:checked')].map((x) => x.dataset.sub) });
  if (t.id === 'cTarget') composerTo();
  if (t.id === 'sPerm' && cur()) return api(`sessions/${S.sel}/update`, { perm: t.value });
  if (t.id === 'cBudget' && cur()) return api(`sessions/${S.sel}/update`, { budget: Number(t.value) || 0 });
  if (t.closest('#composer') && !cur()) LS('compose4', { target: $('#cTarget')?.value, model: $('#cModel')?.value, perm: $('#cPerm')?.value, budget: $('#cBudget')?.value, packs: [...main.querySelectorAll('.cPack:checked')].map((x) => x.value) });
});
main.addEventListener('input', (e) => { if (e.target.id === 'prompt') S.draft = e.target.value; });
main.addEventListener('submit', async (e) => {
  e.preventDefault(); const p = proj(S.pid), f = e.target;
  if (f.id === 'addH' && f.text.value.trim()) return api(`projects/${p.id}/human`, { text: f.text.value.trim(), kind: 'action', by: 'user' });
  if (f.id === 'addF' && f.title.value.trim()) return api(`projects/${p.id}/features`, { title: f.title.value.trim(), status: 'potential', by: 'user' });
  if (f.id === 'addN' && f.text.value.trim()) return api(`projects/${p.id}/notes`, { kind: f.kind.value, text: f.text.value.trim(), by: 'user' });
  if (f.id === 'nodeF') return api(`projects/${p.id}/features`, { id: S.node, title: f.title.value.trim(), def: f.def.value.trim(), done: f.done.value.trim(), deps: [...f.querySelectorAll('[name=dep]:checked')].map((x) => x.value) });
  if (f.id !== 'composer') return;
  const text = $('#prompt').value.trim(); if (!text) return;
  S.draft = ''; $('#prompt').value = '';
  if (cur()) return api(`sessions/${S.sel}/prompt`, { text });
  const [harness, model, host] = ($('#cModel')?.value || 'claude||').split('|'), target = $('#cTarget').value;
  const s = await api('sessions', { projectId: p.id, prompt: text, harness, model, host: host || null, perm: $('#cPerm').value, role: target === 'steward' ? 'steward' : null, worktree: target === 'worktree', featureId: target === 'steward' ? null : $('#cFeature')?.value || null, packs: [...main.querySelectorAll('.cPack:checked')].map((x) => x.value), budget: Number($('#cBudget').value) || 0 });
  S.devFeature = null; if (target === 'steward') return loadStew(s.id, true); openSession(s.id);
});
main.addEventListener('keydown', (e) => { if (e.target.id === 'prompt' && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $('#composer').requestSubmit(); } });

function viewProjects() {
  tree.innerHTML = treeHtml();
  const s = cur(), p = proj(S.pid);
  if (s) { main.innerHTML = sessHtml(s); return fillSess(s); }
  if (p) { main.innerHTML = projectHtml(p); return loadStew(S.sessions.find((x) => x.projectId === p.id && x.role === 'steward' && !x.archived)?.id); }
  const att = S.sessions.filter((x) => !x.archived && ['needs', 'error', 'review'].includes(x.status));
  main.innerHTML = `<div class="pane"><div class="head"><h1>Helm</h1><p>Pick a project on the left. Each has a steward you talk to, a plan, a list of what needs you, and its results.</p></div>
    <h3 style="margin-bottom:8px">Waiting on you</h3>${att.map((x) => `<button class="card" data-sid="${x.id}"><div class="spread"><span>${esc(proj(x.projectId)?.name || '?')} · ${esc(x.title)}</span><span class="st ${x.status}">${WHY[x.status]}</span></div><div class="s">${esc(x.needs || x.lastError || x.summary || '')}</div></button>`).join('') || '<p class="dim">Nothing.</p>'}
    ${S.projects.length ? '' : '<p style="margin-top:20px"><button class="btn primary" id="addP">Add project</button></p>'}</div>`;
}
async function addProject() {
  const root = S.config.projectsRoot || '~/Helm/projects', m = $('#modal'); m.hidden = false;
  const done = (r) => { m.hidden = true; S.pid = r.id; S.sel = null; S.picked = true; render(); };
  m.innerHTML = `<form class="panel" id="np"><div class="spread head"><h2>Add project</h2><button type="button" class="btn small" id="npx">✕</button></div>
    <label class="f"><span class="label">Project name</span><input name="name" placeholder="my-project" autocomplete="off" required></label>
    <p class="mono dim" id="npp" style="overflow-wrap:anywhere">${esc(root)}/…</p>
    <p class="dim" style="font-size:12.5px">An existing folder of that name is added as it is. A new name creates the folder with an empty git repository, so sessions can work in worktrees.</p>
    <div class="spread"><button type="button" class="btn small" id="npb">Choose a folder elsewhere…</button><button class="btn primary">Add</button></div></form>`;
  const f = $('#np'); f.name.focus();
  f.name.oninput = () => ($('#npp').textContent = `${root}/${f.name.value.trim() || '…'}`);
  $('#npx').onclick = () => (m.hidden = true);
  $('#npb').onclick = async () => { const p = await browse('Add project', root); if (p) done(await api('projects', { path: p })); };
  f.onsubmit = async (e) => { e.preventDefault(); done(await api('projects', { name: f.name.value.trim() })); };
}
function browse(title, start) {
  return new Promise((done) => {
    const m = $('#modal'); m.hidden = false;
    const go = async (p) => {
      const r = await api('browse?path=' + encodeURIComponent(p));
      m.innerHTML = `<div class="panel"><div class="spread head"><h2>${esc(title)}</h2><button class="btn small" id="bx">✕</button></div>
        <div class="row" style="margin-bottom:10px"><input id="bp" class="mono" value="${esc(r.path)}" style="flex:1"><button class="btn small" id="bgo">Go</button></div>
        <div style="max-height:46vh;overflow:auto;border:1px solid var(--line)"><button class="card mono" data-p="${esc(r.parent)}">↑ ..</button>${r.items.map((i) => `<button class="card mono" ${i.dir ? `data-p="${esc(r.path + '/' + i.name)}"` : `data-f="${esc(r.path + '/' + i.name)}"`}>${i.dir ? '▸ ' : '  '}${esc(i.name)}</button>`).join('')}</div>
        <div class="spread" style="margin-top:12px"><span class="dim">${r.git ? 'git repository — sessions get worktrees' : 'not a git repo — sessions run in place'}</span><button class="btn primary" id="bok">Choose this folder</button></div></div>`;
      $('#bx').onclick = () => { m.hidden = true; done(null); }; $('#bgo').onclick = () => go($('#bp').value); $('#bok').onclick = () => { m.hidden = true; done(r.path); };
      m.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => go(b.dataset.p)));
      m.querySelectorAll('[data-f]').forEach((b) => (b.onclick = () => { m.hidden = true; done(b.dataset.f); }));
    };
    go(start);
  });
}

// ---------- skills ----------
async function viewSkills() {
  main.innerHTML = '<div class="pane"><p class="dim">Scanning skills…</p></div>';
  const r = await api('skills'); S.skills = r.skills; if (S.view !== 'skills') return;
  const card = (k) => `<button class="panel sk" data-path="${esc(k.path)}" data-name="${esc(k.name)}" style="text-align:left;cursor:pointer;${k.type === 'subroutine' ? 'border-color:var(--violet)' : ''}"><div class="spread"><h3>${esc(k.name)}</h3><span class="chip ${k.uses ? '' : 'dim'}">${k.type === 'subroutine' ? 'subroutine' : k.uses + ' uses'}</span></div>
    <p class="dim" style="margin:6px 0;font-size:12.5px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden">${esc(k.description)}</p><div class="mono dim">${esc(k.scope)} · ${k.files} files${k.projects?.length ? ' · on ' + esc(k.projects.join(', ')) : ''}${k.lastUsed ? ' · used ' + ago(k.lastUsed) + ' ago' : ''}</div></button>`;
  const sc = await api('scout'); if (S.view !== 'skills') return;
  const scout = `<section class="panel" style="margin-bottom:18px;border-color:var(--line2)"><div class="spread"><div><h2>Skill scout</h2><p class="dim" style="margin:4px 0 0;font-size:12.5px;max-width:80ch">Reads the last week of your sessions (what you asked, prompts you had to answer, what failed) and drafts skills that would have made it faster. ${sc.weekly ? 'Runs each Monday morning.' : 'Weekly run is off (Settings).'} Drafts stay here until you install them; installing copies one into <span class="mono">~/.claude/skills</span>, where every Claude Code session can use it.</p></div>
      <div class="row"><span class="by">${sc.scout.running ? 'reading…' : sc.scout.last ? 'last run ' + when(sc.scout.last) : 'never run'}</span><button class="btn small primary" id="scoutRun" ${sc.scout.running ? 'disabled' : ''}>${sc.scout.running ? 'Running…' : 'Run now'}</button></div></div>
    ${sc.scout.note && !sc.scout.running ? `<div class="d" style="white-space:pre-wrap;margin-top:8px;color:var(--dim);font-size:12.5px">${esc(sc.scout.note)}</div>` : ''}
    ${sc.proposals.map((k) => `<div class="hitem"><div class="spread" style="align-items:flex-start"><div><b>${esc(k.name)}</b> ${k.subroutine ? '<span class="tag thread">subroutine</span>' : ''}<div class="d" style="color:var(--dim);font-size:12.5px">${esc(k.description)}</div></div><div class="row" style="flex:none"><button class="btn small" data-pview="${esc(k.name)}">Read</button><button class="btn small primary" data-pinst="${esc(k.name)}" ${k.installed ? 'disabled title="A skill of this name already exists"' : ''}>Install globally</button><button class="btn small warn" data-pdel="${esc(k.name)}">Discard</button></div></div></div>`).join('')}</section>`;
  main.innerHTML = `<div class="pane"><div class="head"><h1>Skills</h1><p>${r.skills.length} skills read from disk. A <b>subroutine</b> is a skill with <span class="mono">type: subroutine</span> in its frontmatter: Helm runs it as fixed steps after any step that changes files, on the projects it is switched on for (project page → Subroutines).</p></div>
    ${scout}<div class="row" style="margin-bottom:14px"><input id="sq" placeholder="Filter skills…" style="max-width:320px"></div><div class="grid">${r.skills.map(card).join('')}</div></div><aside class="side" id="skd"><div class="pane dim">Select a skill to read its instructions.</div></aside>`;
  $('#scoutRun').onclick = async () => { await api('scout/run', {}); viewSkills(); };
  main.querySelectorAll('[data-pview]').forEach((b) => (b.onclick = () => { const k = sc.proposals.find((x) => x.name === b.dataset.pview); $('#skd').innerHTML = `<div class="pane"><div class="head"><h2>${esc(k.name)} · proposed</h2></div><pre class="code" style="white-space:pre-wrap">${esc(k.text)}</pre></div>`; }));
  main.querySelectorAll('[data-pinst]').forEach((b) => (b.onclick = async () => { if (!confirm(`Install "${b.dataset.pinst}" into ~/.claude/skills? Every Claude Code session on this Mac will be able to use it.`)) return; await api('scout/proposal/' + b.dataset.pinst, {}); toast('Installed', true); S.skills = null; viewSkills(); }));
  main.querySelectorAll('[data-pdel]').forEach((b) => (b.onclick = async () => { await api('scout/proposal/' + b.dataset.pdel, undefined, 'DELETE'); viewSkills(); }));
  $('#sq').oninput = (e) => { const q = e.target.value.toLowerCase(); main.querySelectorAll('.sk').forEach((b) => (b.style.display = b.textContent.toLowerCase().includes(q) ? '' : 'none')); };
  main.querySelectorAll('.sk').forEach((b) => (b.onclick = async () => { const t = await api('skill?path=' + encodeURIComponent(b.dataset.path));
    $('#skd').innerHTML = `<div class="pane"><div class="spread head"><h2>${esc(b.dataset.name)}</h2><button class="btn small primary" id="useSk">Use in composer</button></div><div class="mono dim" style="margin-bottom:10px;overflow-wrap:anywhere">${esc(b.dataset.path)}</div><pre class="code" style="white-space:pre-wrap">${esc(t.text)}</pre></div>`;
    $('#useSk').onclick = () => { S.draft = `/${b.dataset.name} `; S.view = 'projects'; render(); $('#prompt')?.focus(); }; }));
}

// ---------- knowledge ----------
async function viewKnowledge(edit) {
  const p = proj(S.pid) || S.projects[0];
  const k = p ? await api(`projects/${p.id}/knowledge`) : null; if (S.view !== 'knowledge') return;
  const pk = edit || { name: '', notes: '', paths: [] };
  const folder = (t, f, hi) => `<div class="panel" style="${hi ? 'border-color:var(--cyan)' : ''}"><div class="spread"><h3>${t}</h3><span class="chip">${f.files.length} files</span></div><div class="mono dim" style="overflow-wrap:anywhere;margin:4px 0 8px">${esc(f.dir)}</div>${f.files.map((x) => `<button class="card mono flink" data-file="${esc(x.path)}" style="padding:5px 0">${esc(x.name)} <span class="dim">· ${ago(x.modified)}</span></button>`).join('')}</div>`;
  main.innerHTML = `<div class="pane"><div class="head"><h1>Knowledge</h1><p>Two shared folders are carried by every session automatically: one global, one for the project. Agents read each folder's INDEX.md first and can add notes. Packs are extra pinned references you attach from the composer.</p></div>
    ${k ? `<div class="row" style="margin-bottom:12px"><span class="label">Project</span><select id="kp" style="width:auto">${S.projects.map((x) => `<option value="${x.id}" ${x.id === p.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(320px,1fr));margin-bottom:22px">${folder(`${esc(p.name)} · project folder`, k.project, true)}${folder('Global · meta folder', k.global, false)}</div>` : '<p class="dim">Add a project to get its shared folder.</p>'}
    <h2 style="margin-bottom:10px">Packs</h2><div class="grid">${S.packs.map((x) => `<div class="panel"><div class="spread"><h3>${esc(x.name)}</h3><span class="chip">${S.sessions.filter((s) => (s.packs || []).includes(x.id)).length} sessions</span></div><p class="dim" style="font-size:12.5px">${esc(x.notes)}</p>
      <div class="mono dim" style="overflow-wrap:anywhere">${x.paths.map((y) => `${(x.missing || []).includes(y) ? '<span style="color:var(--coral)">missing</span> ' : ''}${esc(y)}`).join('<br>')}</div><div class="row" style="margin-top:10px"><button class="btn small" data-edit="${x.id}">Edit</button><button class="btn small warn" data-del="${x.id}">Delete</button></div></div>`).join('') || '<p class="dim">No packs yet.</p>'}</div></div>
    <aside class="side" id="kside"><form class="pane" id="pk"><h2 style="margin-bottom:14px">${edit?.id ? 'Edit pack' : 'New pack'}</h2>
      <label class="f"><span class="label">Name</span><input name="name" value="${esc(pk.name)}" required></label><label class="f"><span class="label">Standing note to agents</span><textarea name="notes">${esc(pk.notes)}</textarea></label>
      <label class="f"><span class="label">Paths · one per line</span><textarea name="paths" class="mono" rows="5" placeholder="~/Documents/notes/…">${esc(pk.paths.join('\n'))}</textarea></label>
      <div class="spread"><button type="button" class="btn small" id="pkb">Browse…</button><button class="btn primary">Save pack</button></div></form></aside>`;
  if ($('#kp')) $('#kp').onchange = (e) => { S.pid = e.target.value; viewKnowledge(); };
  main.querySelectorAll('.kf').forEach((b) => (b.onclick = async () => { const t = await api('knowledge/file?path=' + encodeURIComponent(b.dataset.kf)); $('#kside').innerHTML = `<div class="pane"><div class="spread head"><h2>${esc(b.dataset.kf.split('/').pop())}</h2><button class="btn small" id="kx">✕</button></div><pre class="code" style="white-space:pre-wrap">${esc(t.text)}</pre></div>`; $('#kx').onclick = () => viewKnowledge(); }));
  $('#pk').onsubmit = async (e) => { e.preventDefault(); const f = e.target; await api('packs', { id: edit?.id, name: f.name.value, notes: f.notes.value, paths: f.paths.value.split('\n') }); viewKnowledge(); };
  $('#pkb').onclick = async () => { const f = $('#pk'), keep = { id: edit?.id, name: f.name.value, notes: f.notes.value, paths: f.paths.value.split('\n').filter(Boolean) }; const x = await browse('Pin a file or folder', '~/Documents'); if (x) keep.paths.push(x); viewKnowledge(keep); };
  main.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => viewKnowledge(S.packs.find((x) => x.id === b.dataset.edit))));
  main.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => { if (confirm('Delete this pack? The files themselves are untouched.')) { await api('packs/' + b.dataset.del, undefined, 'DELETE'); viewKnowledge(); } }));
}

// ---------- models ----------
async function viewModels() {
  main.innerHTML = '<div class="pane"><p class="dim">Checking model stations…</p></div>';
  const r = S.models = await api('models'); if (S.view !== 'models') return;
  main.innerHTML = `<div class="pane"><div class="head"><h1>Models</h1><p>Claude models run the full Claude Code harness. Ollama models are chat-only scouts (free, local). Jev is the classifier used for step tagging: ${r.jev ? 'found' : 'script not found'}.</p></div>
    <table><tr><th>Model</th><th>Harness</th><th>Tier</th><th>State</th><th>Sessions</th><th>Spend</th></tr>
    ${r.models.map((m) => { const sp = r.spend[`${m.harness}:${m.model}`] || {}; return `<tr><td>${esc(m.label)}<div class="mono dim">${esc(m.note || '')}</div></td><td class="mono">${esc(m.harness)}</td><td>${esc(m.tier)}</td><td><span class="st ${m.available ? 'idle' : 'error'}">${m.available ? 'ready' : 'offline'}</span></td><td class="mono">${sp.sessions || 0}</td><td class="mono">${money(sp.cost)}</td></tr>`; }).join('')}</table></div>
    <aside class="side"><div class="pane"><h2 style="margin-bottom:10px">Routing</h2><p class="dim">Default model, hosts and limits are on the Settings page.</p><button class="btn small" id="toSet">Open settings</button></div></aside>`;
  $('#toSet').onclick = () => { S.view = 'settings'; render(); };
}

// ---------- settings ----------
async function viewSettings() {
  const [a, sk] = await Promise.all([api('about'), S.skills ? { skills: S.skills } : api('skills')]); S.skills = sk.skills; if (S.view !== 'settings') return;
  const c = S.config, subs = S.skills.filter((k) => k.type === 'subroutine'), sel = (name, opts, cur) => `<select name="${name}">${opts.map(([v, n]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${n}</option>`).join('')}</select>`;
  const sec = (t, d, h) => `<section class="panel" style="margin-bottom:16px"><h2>${t}</h2><p class="dim" style="margin:4px 0 12px;font-size:12.5px">${d}</p>${h}</section>`;
  main.innerHTML = `<form class="pane" id="set" style="max-width:860px"><div class="head spread"><div><h1>Settings</h1><p>Saved on this Mac's Helm server, so they apply from every device.</p></div><button class="btn primary">Save settings</button></div>
    ${sec('Sessions', 'Defaults for the composer. Each can still be changed per message.', `
      <div class="row" style="align-items:flex-start"><label class="f" style="flex:1"><span class="label">Default Claude model</span>${sel('defaultModel', [['opus', 'Opus 5.5'], ['fable', 'Fable 5.2'], ['sonnet', 'Sonnet 5.5'], ['haiku', 'Haiku 5.5']], c.defaultModel)}</label>
      <label class="f" style="flex:2"><span class="label">Default permissions</span>${sel('defaultPerm', PERMS, c.defaultPerm)}</label>
      <label class="f" style="flex:1"><span class="label">Agent-started sessions at once</span><input name="maxRunning" type="number" min="1" max="32" value="${c.maxRunning}"></label></div>`)}
    ${sec('Always allowed', 'These run in every session without asking, in any permission mode. One rule per line: a tool name, or a tool with a pattern such as <span class="mono">Bash(curl *)</span>. A chained command runs unprompted only when every part of it is covered. Anything not listed follows the permission mode of the session.', `
      <textarea name="allowRules" class="mono" rows="8">${esc((c.allowRules || []).join('\n'))}</textarea>`)}
    ${sec('Billing', `Which account Claude sessions run on. The Claude Code login uses your signed-in Claude plan, so the dollar figures Helm shows are what the same usage would cost on the API, not a charge; your real limit is the plan's usage window (top bar). ${a.keyInEnv ? 'An API key is present in the shell environment of this Mac: on "API key" every session is charged to it.' : 'No API key is present in the environment, so sessions use the login either way.'}`, `
      <label class="f" style="max-width:420px"><span class="label">Run Claude sessions on</span>${sel('billing', [['login', 'Claude Code login (your plan)'], ['apiKey', 'API key from the environment (pay per use)']], c.billing || 'login')}</label>`)}
    ${sec('New projects', 'Where a project added by name lives, and what a new project starts with.', `
      <label class="f"><span class="label">Projects root</span><input name="projectsRoot" class="mono" value="${esc(c.projectsRoot)}"></label>
      <div class="row" style="align-items:flex-start"><label class="f" style="flex:1"><span class="label">Step tagging</span>${sel('newTagger', [['off', 'Off'], ['jev', 'Jev (cloud)'], ['local', 'Local model']], c.newTagger)}</label>
      <div class="f" style="flex:2"><span class="label">Subroutines switched on</span><div class="row" style="margin-top:6px">${subs.map((k) => `<label class="c chip"><input type="checkbox" name="newSub" value="${esc(k.name)}" ${(c.newSubroutines || []).includes(k.name) ? 'checked' : ''}> ${esc(k.name)}</label>`).join('') || '<span class="dim">none found</span>'}</div></div></div>`)}
    ${sec('Knowledge', 'The shared folders every session reads: one global, one per project.', `
      <label class="f"><span class="label">Shared knowledge root</span><input name="knowledgeRoot" class="mono" value="${esc(c.knowledgeRoot)}"></label>${a.knowledgeExists ? '' : '<p class="err">This folder does not exist yet; it is created when a session first needs it.</p>'}`)}
    ${sec('Models and tagging', 'Local model hosts and the classifiers used for step tagging.', `
      <label class="f"><span class="label">Ollama hosts · one per line</span><textarea name="hosts" class="mono" rows="2">${esc((c.ollamaHosts || []).join('\n'))}</textarea></label>
      <div class="row" style="align-items:flex-start"><label class="f" style="flex:2"><span class="label">Jev classifier script ${a.jev ? '' : '· <span style="color:var(--coral)">not found</span>'}</span><input name="jevPath" class="mono" value="${esc(c.jevPath)}"></label>
      <label class="f" style="flex:1"><span class="label">Local tagging model</span><input name="localTagger" class="mono" value="${esc(c.localTagger || '')}"></label></div>`)}
    ${sec('Skill scout', 'Once a week, on Monday morning, an agent reads how the week went and drafts skills that would speed it up. Drafts wait on the Skills page until you install them.', `
      <label class="c"><input type="checkbox" name="scoutWeekly" ${c.scoutWeekly ? 'checked' : ''}> Run the skill scout weekly</label>`)}
    ${sec('This device', 'Kept in this browser or app window only.', `
      <label class="c"><input type="checkbox" id="setNotify" ${LS('notify') === false ? '' : 'checked'}> Notify me when a session needs me, is ready for review, or fails (Mac app)</label>
      <label class="c" style="margin-top:6px"><input type="checkbox" id="setArch" ${S.showArchived ? 'checked' : ''}> Show archived sessions in the sidebar</label>`)}
    ${sec('About', 'Read-only.', `<table>${[['Helm folder', a.root], ['Data', a.data], ['Version', a.commit || 'not committed'], ['Server', `port ${a.port} · Node ${a.node} · up ${ago(a.started)}`], ['Tailnet', a.tailnet ? `${a.tailnet.name} (${a.tailnet.ip})` : 'not detected'], ['Claude CLI', a.claude || 'not found'], ['opencode', a.opencode || 'not found']].map(([k, v]) => `<tr><td class="label" style="white-space:nowrap">${k}</td><td class="mono" style="overflow-wrap:anywhere">${esc(v)}</td></tr>`).join('')}</table>`)}
  </form>`;
  $('#setNotify').onchange = (e) => LS('notify', e.target.checked);
  $('#setArch').onchange = (e) => { S.showArchived = e.target.checked; };
  $('#set').onsubmit = async (e) => { e.preventDefault(); const f = e.target;
    S.config = await api('config', { defaultModel: f.defaultModel.value, defaultPerm: f.defaultPerm.value, maxRunning: Number(f.maxRunning.value) || 8, projectsRoot: f.projectsRoot.value.trim(), knowledgeRoot: f.knowledgeRoot.value.trim(), newTagger: f.newTagger.value, newSubroutines: [...f.querySelectorAll('[name=newSub]:checked')].map((x) => x.value), ollamaHosts: f.hosts.value.split('\n').map((x) => x.trim().replace(/\/$/, '')).filter(Boolean), jevPath: f.jevPath.value.trim(), scoutWeekly: f.scoutWeekly.checked, billing: f.billing.value, allowRules: f.allowRules.value.split('\n').map((x) => x.trim()).filter(Boolean), localTagger: f.localTagger.value.trim() });
    S.models = null; api('models').then((r) => (S.models = r)); toast('Settings saved', true); };
}

// ---------- profile ----------
async function viewProfile() {
  const r = await api('profile'); if (S.view !== 'profile') return;
  const bars = (obj, n = 8) => { const e = Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n), mx = e[0]?.[1] || 1; return e.map(([k, v]) => `<div style="margin-bottom:8px"><div class="spread mono"><span>${esc(k)}</span><span class="dim">${v}</span></div><div class="bar"><i style="width:${(v / mx) * 100}%"></i></div></div>`).join('') || '<p class="dim">Nothing recorded yet.</p>'; };
  const days = [], d0 = new Date(); d0.setHours(12); for (let i = 118 + d0.getDay(); i >= 0; i--) { const d = new Date(d0 - i * 864e5).toISOString().slice(0, 10); days.push([d, r.days[d] || { helm: 0, claude: 0 }]); }
  const mx = Math.max(1, ...days.map(([, v]) => v.helm + v.claude));
  main.innerHTML = `<div class="pane"><div class="head"><h1>Profile</h1><p>Counts come from sessions actually run; nothing here is awarded. The journal is yours — the only place “what I learned” is recorded, in your words.</p></div>
    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(150px,1fr));margin-bottom:22px">${[['Sessions', r.sessions], ['Turns', r.turns], ['Subagents commanded', r.agents], ['Features built', r.shipped.length], ['Spend', money(r.cost)]].map(([l, v]) => `<div class="panel stat"><b>${v}</b><span class="label">${l}</span></div>`).join('')}</div>
    <div class="panel" style="margin-bottom:22px;overflow-x:auto"><div class="spread" style="margin-bottom:10px"><span class="label">Activity · last 17 weeks</span><span class="dim" style="font-size:12px">fill = Claude Code transcripts touched that day (all apps); cyan ring = sessions started in Helm</span></div>
      <div class="cal">${days.map(([d, v]) => `<i title="${d}: ${v.helm} Helm, ${v.claude} Claude Code" style="background:rgba(95,214,232,${((v.helm + v.claude) / mx) * 0.85});${v.helm ? 'border-color:var(--cyan)' : ''}"></i>`).join('')}</div></div>
    <div class="grid"><div class="panel"><div class="label" style="margin-bottom:10px">Features built · from project ledgers</div>${r.shipped.slice(0, 10).map((f) => `<div class="item implemented"><div>${esc(f.title)}</div><div class="by">${esc(f.project)} · ${when(f.ts)}</div></div>`).join('') || '<p class="dim">None recorded yet.</p>'}</div>
      <div class="panel"><div class="label" style="margin-bottom:10px">Domains touched · files edited by type</div>${bars(r.exts)}</div>
      <div class="panel"><div class="label" style="margin-bottom:10px">Tools commanded</div>${bars(r.tools)}</div><div class="panel"><div class="label" style="margin-bottom:10px">Skills invoked</div>${bars(r.skills)}</div></div></div>
    <aside class="side"><form class="pane" id="jr" style="flex:none"><h2 style="margin-bottom:12px">Journal</h2><label class="f"><span class="label">What did you learn or get better at?</span><textarea name="text" required></textarea></label>
      <div class="row"><input name="tag" placeholder="area (optional)" style="flex:1"><button class="btn primary">Log</button></div></form>
      <div class="list">${r.journal.slice().reverse().map((j) => `<div class="card" style="cursor:default"><div class="spread"><span class="mono dim">${new Date(j.ts).toISOString().slice(0, 10)}${j.tag ? ' · ' + esc(j.tag) : ''}</span><button class="btn small" data-jd="${j.id}">✕</button></div><div style="white-space:pre-wrap">${esc(j.text)}</div></div>`).join('') || '<p class="dim" style="padding:0 26px">No entries yet.</p>'}</div></aside>`;
  $('#jr').onsubmit = async (e) => { e.preventDefault(); await api('journal', { text: e.target.text.value, tag: e.target.tag.value }); viewProfile(); };
  main.querySelectorAll('[data-jd]').forEach((b) => (b.onclick = async () => { await api('journal/' + b.dataset.jd, undefined, 'DELETE'); viewProfile(); }));
}

// ---------- devices ----------
async function viewDevices(make) {
  const r = await api('devices', make ? {} : undefined); if (S.view !== 'devices') return;
  main.innerHTML = `<div class="pane"><div class="head"><h1>Devices</h1><p>Helm listens on this machine and on its Tailscale address only — never the local network. A phone on your tailnet opens the address below and pairs once with a six-digit code. Permission requests from sessions appear there too, with Allow and Deny.</p></div>
    <div class="grid"><div class="panel"><div class="label">Address for other devices</div><p class="mono" style="font-size:14px;overflow-wrap:anywhere">${r.url ? esc(r.url) : 'Tailscale not detected — local only'}</p>${r.tailnet ? `<p class="mono dim">${esc(r.tailnet.ip)}:${r.port}</p>` : ''}</div>
    <div class="panel"><div class="label">Pairing</div>${r.pairing ? `<p style="font:300 34px var(--mono);letter-spacing:.3em;margin:8px 0">${r.pairing.code}</p><p class="dim">Valid for five minutes, single use.</p>` : S.local ? '<p class="dim">Create a code, then type it on the new device.</p><button class="btn primary" id="mk">New pairing code</button>' : '<p class="dim">Pairing codes can only be created on the Mac itself.</p>'}</div>
    <div class="panel"><div class="label">This connection</div><p>${S.local ? 'Local (this Mac)' : 'Remote, paired'}</p><p class="mono dim">${esc(S.host || '')}</p></div></div></div>`;
  if ($('#mk')) $('#mk').onclick = () => viewDevices(true);
}

// ---------- file preview: a pane on the right, opened from any file link ----------
const PV = { path: null, raw: false, wrap: true, data: null };
function previewCwd() { const s = cur() || S.sessions.find((x) => x.id === Stew.sid); return s?.cwd || proj(S.pid)?.path || ''; }
async function openFile(file, cwd) {
  let el = $('#preview'); if (!el) { el = document.createElement('aside'); el.id = 'preview'; document.body.appendChild(el); }
  el.hidden = false; el.innerHTML = '<div class="pvh"><span class="dim">Opening…</span></div>';
  try { PV.data = await api(`file?path=${encodeURIComponent(file)}&cwd=${encodeURIComponent(cwd ?? previewCwd())}`); } catch (e) { el.innerHTML = `<div class="pvh spread"><span class="err">${esc(e.message)}</span><button class="btn small" data-pv="close">✕</button></div>`; return; }
  PV.line = Number(String(file).match(/:(\d+)$/)?.[1]) || 0; drawPreview();
}
function drawPreview() {
  const el = $('#preview'), d = PV.data; if (!el || !d) return;
  const name = d.path.split('/').pop(), isMd = /^(md|markdown)$/.test(d.ext || ''), kb = d.bytes ? (d.bytes / 1024).toFixed(1) + ' KB' : '';
  let body;
  if (d.kind === 'dir') body = `<div class="pvb">${d.items.map((x) => `<a class="flink card mono" data-file="${esc(d.path + '/' + x.name)}" data-cwd="/">${x.dir ? '▸ ' : '  '}${esc(x.name)}</a>`).join('') || '<p class="dim">Empty folder.</p>'}</div>`;
  else if (d.kind === 'image' || (d.kind === 'svg' && !PV.raw)) body = `<div class="pvb" style="text-align:center"><img src="/api/raw?path=${encodeURIComponent(d.path)}" alt="${esc(name)}" style="max-width:100%"></div>`;
  else if (d.kind === 'binary' || d.kind === 'big') body = `<div class="pvb"><p class="dim">${d.kind === 'big' ? 'Too large to preview' : 'Not a text file'} (${kb}).</p></div>`;
  else if (isMd && !PV.raw) body = `<div class="pvb ev text doc">${md(d.text.replace(/^---\n[\s\S]*?\n---\n?/, (fm) => '```yaml\n' + fm.replace(/^---\n|\n---\n?$/g, '') + '\n```\n'))}</div>`;
  else { const lines = d.text.split('\n'), hl = highlight(d.text, isMd ? 'text' : d.ext).split('\n');
    body = `<div class="pvb code ${PV.wrap ? 'wrap' : ''}"><table class="src">${hl.map((l, n) => `<tr class="${n + 1 === PV.line ? 'at' : ''}"><td class="ln">${n + 1}</td><td>${l || ' '}</td></tr>`).join('')}</table></div>`; if (lines.length > 6000) body = `<div class="pvb code"><pre>${esc(d.text)}</pre></div>`; }
  el.innerHTML = `<div class="pvh"><div class="spread"><h3 style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(name)}</h3><div class="row" style="flex-wrap:nowrap">
      ${isMd || d.kind === 'svg' ? `<div class="seg"><button data-pv="rendered" class="${PV.raw ? '' : 'on'}">Rendered</button><button data-pv="raw" class="${PV.raw ? 'on' : ''}">Source</button></div>` : ''}
      ${d.kind === 'text' || d.kind === 'svg' ? `<button class="btn small" data-pv="wrap">${PV.wrap ? 'No wrap' : 'Wrap'}</button><button class="btn small" data-pv="copy">Copy</button>` : ''}<button class="btn small" data-pv="reload" title="Read the file again">↻</button><button class="btn small" data-pv="close" title="Close (Esc)">✕</button></div></div>
    <div class="mono dim" style="overflow-wrap:anywhere;margin-top:3px">${esc(d.path)}${kb ? ' · ' + kb : ''}${d.modified ? ' · changed ' + ago(d.modified) + ' ago' : ''}</div></div>${body}`;
  el.querySelector('tr.at')?.scrollIntoView({ block: 'center' });
}
document.addEventListener('click', (e) => {
  const f = e.target.closest('[data-file]'); if (f) { e.preventDefault(); e.stopPropagation(); return openFile(f.dataset.file, f.dataset.cwd); }
  const c = e.target.closest('.copy'); if (c) { navigator.clipboard?.writeText(c.closest('.cb').querySelector('pre').innerText); c.textContent = 'copied'; return setTimeout(() => (c.textContent = 'copy'), 1200); }
  const b = e.target.closest('[data-pv]'); if (!b) return; const k = b.dataset.pv;
  if (k === 'close') return ($('#preview').hidden = true);
  if (k === 'raw' || k === 'rendered') PV.raw = k === 'raw'; if (k === 'wrap') PV.wrap = !PV.wrap;
  if (k === 'copy') { navigator.clipboard?.writeText(PV.data.text); return toast('Copied', true); }
  if (k === 'reload') return openFile(PV.data.path, '/');
  drawPreview();
}, true);
addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#preview') && !$('#preview').hidden) $('#preview').hidden = true; });

// ---------- render + live ----------
// say where the composer's text will go, and put the cursor there when a project or session opens
function composerTo() {
  const p = proj(S.pid), t = $('#cTarget'), to = $('#cTo'); if (!p || !to || cur() || !t) return;
  to.textContent = `typing to ${p.name} → ${t.value === 'steward' ? 'its steward' : t.value === 'inplace' ? 'a new session in the main checkout' : 'a new worktree'}`;
}
function render() {
  chrome();
  ({ projects: viewProjects, skills: viewSkills, knowledge: viewKnowledge, models: viewModels, profile: viewProfile, devices: viewDevices, settings: viewSettings })[S.view]();
  if (S.view === 'projects') { composerTo(); if (innerWidth > 860 && !main.contains(document.activeElement)) $('#prompt')?.focus({ preventScroll: true }); }
}
let softT;
// re-render the projects view without losing what is being typed or where the page is scrolled
const soft = () => { clearTimeout(softT); softT = setTimeout(() => { chrome(); if (S.view !== 'projects') return;
  const a = document.activeElement, keep = a && main.contains(a) && a.id ? { id: a.id, v: a.value, s: a.selectionStart } : null, sc = $('.scroll')?.scrollTop, bs = $('#body')?.scrollTop, det = $('.chips details')?.open, det2 = $('.setup')?.open, mo = $('.missionbox')?.open, ss0 = $('#stew')?.scrollTop;
  if (a && main.contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName) && a.id !== 'prompt' && a.type !== 'checkbox') return (tree.innerHTML = treeHtml()); // mid-edit in a field: only refresh the tree // mid-edit in a ledger field: only refresh the tree
  viewProjects();
  if (det2 && $('.setup')) $('.setup').open = true; if (mo !== undefined && $('.missionbox')) $('.missionbox').open = mo;
  if (keep) { const n = $('#' + keep.id); if (n) { n.focus(); if (keep.id === 'prompt') { n.value = keep.v; try { n.setSelectionRange(keep.s, keep.s); } catch {} } } }
  composerTo(); if (!S.sel) fillStew(); if (sc !== undefined && $('.scroll')) $('.scroll').scrollTop = sc; if (bs !== undefined && $('#body') && S.tab !== 'convo') $('#body').scrollTop = bs; if (det && $('.chips details')) $('.chips details').open = true; }, 80); };
function connect() {
  const es = new EventSource('/api/stream');
  es.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.type === 'session') { const i = S.sessions.findIndex((s) => s.id === d.session.id), was = S.sessions[i]?.status, nowS = d.session.status;
      if (LS('notify') !== false && was && was !== nowS && ['needs', 'review', 'error', 'idle'].includes(nowS) && was !== 'review') window.webkit?.messageHandlers?.helm?.postMessage({ type: 'notify', title: `${WHY[nowS]}: ${d.session.title}`, body: d.session.needs || d.session.lastError || d.session.summary || d.session.lastText || '' });
      if (i >= 0) S.sessions[i] = d.session; else S.sessions.push(d.session); soft(); }
    else if (d.type === 'project') { const i = S.projects.findIndex((p) => p.id === d.project.id), open = (x) => (x?.human || []).filter((h) => !h.resolved).length; if (LS('notify') !== false && open(d.project) > open(S.projects[i])) window.webkit?.messageHandlers?.helm?.postMessage({ type: 'notify', title: `${d.project.name} needs you`, body: d.project.human.filter((h) => !h.resolved).at(-1)?.text || '' }); if (i >= 0) S.projects[i] = d.project; else S.projects.push(d.project); soft(); }
    else if (d.type === 'projects') { S.projects = d.projects; soft(); }
    else if (d.type === 'reload') { load(); }
    else if (d.type === 'scout') { if (S.view === 'skills') viewSkills(); }
    else if (d.type === 'packs') { S.packs = d.packs; }
    else if (d.type === 'rate') { S.rateLimit = d.rateLimit; chrome(); }
    else if (!S.sel && d.sid === Stew.sid && d.type === 'delta') { Stew.typing += d.text; fillStew(); }
    else if (!S.sel && d.sid === Stew.sid && d.type === 'event') { Stew.events.push(d.ev); if (d.ev.kind === 'text' && !d.ev.parent) Stew.typing = ''; fillStew(); }
    else if (d.sid === S.sel && d.type === 'delta') { S.typing += d.text; if (S.tab === 'convo') fillSess(cur()); }
    else if (d.sid === S.sel && d.type === 'event') { S.events.push(d.ev); if (d.ev.kind === 'text' && !d.ev.parent) S.typing = ''; if (S.tab !== 'changes') fillSess(cur()); }
  };
  es.onerror = () => { es.close(); const again = () => setTimeout(() => load().then(connect, again), 2000); again(); };
}
async function load() {
  Object.assign(S, await api('state'));
  if (!S.models) api('models').then((r) => { S.models = r; soft(); });
  if (!S.skills) api('skills').then((r) => { S.skills = r.skills; soft(); });
  if (S.sel && !cur()) S.sel = null; if (S.pid && !proj(S.pid)) S.pid = null;
  render();
}
load().then(connect);
let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => S.view === 'projects' && soft(), 150); });
