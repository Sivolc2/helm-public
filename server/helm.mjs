// Helm server: projects → worktree sessions, a per-project ledger, live permissions, streamed to any device.
// Zero npm dependencies (Node >= 22). Start: node server/helm.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = process.env.HELM_DATA || path.join(ROOT, 'data');
const WEB = path.join(ROOT, 'web');
const PORT = Number(process.env.HELM_PORT || 8941);
const HOME = os.homedir();
const API = `http://127.0.0.1:${PORT}`;
const CTL = path.join(ROOT, 'bin');
fs.mkdirSync(path.join(DATA, 'sessions'), { recursive: true });
fs.mkdirSync(path.join(DATA, 'worktrees'), { recursive: true });

const sh = (cmd, args, opts = {}) => {
  try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32e6, ...opts }).replace(/\s+$/, ''); }
  catch (e) { if (opts.throw) throw new Error((e.stderr || e.message || '').toString().trim()); return ''; }
};
const which = (bin) => sh('/bin/zsh', ['-lc', `whence -p ${bin}`]);
const BIN = { claude: which('claude'), opencode: which('opencode'), tailscale: which('tailscale'), python: which('python3') };
const slug = (s) => (s || 'task').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 36) || 'task';
const id = () => crypto.randomBytes(5).toString('hex');
const now = () => Date.now();
const tilde = (p) => String(p || '').replace(/^~/, HOME);
const brief = (v, n = 600) => { const t = typeof v === 'string' ? v : JSON.stringify(v); return t.length > n ? t.slice(0, n) + '…' : t; };

// ---------- state ----------
const STATE_FILE = path.join(DATA, 'state.json');
const state = Object.assign({ projects: [], sessions: [], packs: [], journal: [], config: {} },
  fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {});
state.config = { ollamaHosts: ['http://127.0.0.1:11434'], defaultModel: 'opus', defaultPerm: 'auto', scoutWeekly: true, billing: 'login',
  knowledgeRoot: '~/Helm/knowledge', jevPath: '', maxRunning: 8, projectsRoot: '~/Helm/projects', newTagger: 'off', newSubroutines: [], localTagger: 'gemma3:4b',
  // allowed in every session without asking, whatever its permission mode
  allowRules: ['WebFetch', 'WebSearch', 'Bash(mkdir *)', 'Bash(curl *)', 'Bash(wc *)', 'Bash(ls *)', 'Bash(cat *)', 'Bash(head *)', 'Bash(tail *)', 'Bash(grep *)', 'Bash(rg *)', 'Bash(find *)', 'Bash(git status*)', 'Bash(git diff*)', 'Bash(git log*)', 'Bash(git show*)'], ...state.config };
let saveTimer;
const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 1)), 150); };
for (const s of state.sessions) { if (s.status === 'running' || s.pending?.length) s.status = 'stopped'; s.pending = []; }
for (const p of state.projects) Object.assign(p, { mission: '', features: [], threads: [], notes: [], subroutines: [], tagger: 'off', plan: null, human: [], ...p });
for (const s of state.sessions) if (s.role === 'manager') { s.role = 'steward'; s.title = s.title.replace(/ manager$/, ' steward'); }

const TOKEN_FILE = path.join(DATA, 'token');
if (!fs.existsSync(TOKEN_FILE)) fs.writeFileSync(TOKEN_FILE, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
const TOKEN = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
let pairing = null, rateLimit = null;
const STARTED = now();

// ---------- live stream (SSE) ----------
const clients = new Set();
const emit = (msg) => { const line = `data: ${JSON.stringify(msg)}\n\n`; for (const c of clients) c.write(line); };
const pubSession = (s) => { save(); emit({ type: 'session', session: s }); };
const pubProject = (p) => { save(); emit({ type: 'project', project: p }); };
const logFile = (sid) => path.join(DATA, 'sessions', `${sid}.jsonl`);
const readEvents = (sid) => fs.existsSync(logFile(sid)) ? fs.readFileSync(logFile(sid), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
function record(s, ev) { ev.ts = ev.ts || now(); fs.appendFileSync(logFile(s.id), JSON.stringify(ev) + '\n'); emit({ type: 'event', sid: s.id, ev }); return ev; }
const proj = (pid) => { const p = state.projects.find((x) => x.id === pid); if (!p) throw new Error('No such project'); return p; };
const sess = (sid) => { const s = state.sessions.find((x) => x.id === sid); if (!s) throw new Error('No such session'); return s; };

// ---------- knowledge: one global folder + one per project, plus named packs of pinned paths ----------
const kRoot = () => tilde(state.config.knowledgeRoot);
function kDir(p) {
  const dir = path.join(kRoot(), p ? slug(p.name) : '_global');
  if (!fs.existsSync(path.join(dir, 'INDEX.md'))) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'INDEX.md'), p
      ? `# ${p.name} — shared knowledge\n\nOne line per note in this folder. Agents working on ${p.name} read this first.\n`
      : `# Global shared knowledge\n\nOne line per note in this folder. Every Helm session reads this first.\n`);
  }
  return dir;
}
function kList(dir) {
  return fs.readdirSync(dir, { recursive: true }).filter((f) => !f.split(path.sep).some((x) => x.startsWith('.'))).map((f) => { const full = path.join(dir, f), st = fs.statSync(full); return st.isFile() ? { name: f, path: full, bytes: st.size, modified: st.mtimeMs } : null; }).filter(Boolean).sort((a, b) => (b.name === 'INDEX.md') - (a.name === 'INDEX.md') || b.modified - a.modified).slice(0, 300);
}
function packPrompt(ids) {
  const packs = state.packs.filter((p) => (ids || []).includes(p.id)); const dirs = new Set(); let text = '';
  if (packs.length) text += 'Pinned knowledge packs for this session (the user\'s standing references; read when relevant):\n';
  for (const p of packs) {
    text += `\n## ${p.name}\n${p.notes ? p.notes + '\n' : ''}`;
    for (const raw of p.paths || []) { const f = tilde(raw); text += `- ${f}\n`; if (fs.existsSync(f)) dirs.add(fs.statSync(f).isDirectory() ? f : path.dirname(f)); }
  }
  return { text, dirs: [...dirs] };
}

// ---------- projects, ledger ----------
function addProject({ path: p, name, meta }) {
  if (!p && name) { // by default a project lives in a folder of the same name under the projects root
    if (!/^[\w][\w .-]*$/.test(name)) throw new Error('Use a plain folder name (letters, numbers, dashes)');
    p = path.join(tilde(state.config.projectsRoot), name);
    if (!fs.existsSync(p)) { fs.mkdirSync(p, { recursive: true }); sh('git', ['-C', p, 'init', '-q'], { throw: true }); sh('git', ['-C', p, '-c', 'user.name=Helm', '-c', 'user.email=helm@local', 'commit', '-q', '--allow-empty', '-m', 'Start'], { throw: true }); }
  }
  p = path.resolve(tilde(p));
  if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw new Error(`No such folder: ${p}`);
  const existing = state.projects.find((x) => x.path === p); if (existing) return existing;
  const top = sh('git', ['-C', p, 'rev-parse', '--show-toplevel']);
  const pr = { id: id(), name: name || path.basename(p), path: p, git: !!top && fs.realpathSync(top) === fs.realpathSync(p), created: now(), meta: !!meta,
    mission: '', features: [], threads: [], notes: [], subroutines: [...(state.config.newSubroutines || [])], tagger: state.config.newTagger || 'off', plan: null, human: [] };
  state.projects.push(pr); kDir(pr); pubProject(pr); return pr;
}
function upsertFeature(p, b) {
  let f = b.id && p.features.find((x) => x.id === b.id);
  if (!f && b.title) f = p.features.find((x) => x.title.toLowerCase() === b.title.toLowerCase());
  if (b.status && !['implemented', 'developing', 'potential', 'deprecated'].includes(b.status)) throw new Error('status must be implemented, developing, potential or deprecated');
  if (!f) { if (!b.title) throw new Error('feature needs a title'); f = { id: id(), title: b.title.slice(0, 90), def: '', status: 'potential', ts: now(), by: b.by || 'user', rank: p.features.length }; p.features.push(f); }
  const was = f.status;
  for (const k of ['title', 'def', 'status', 'rank', 'done', 'deps', 'plan', 'why']) if (b[k] !== undefined && b[k] !== null) f[k] = b[k];
  if (f.status === 'deprecated' && was !== 'deprecated') Object.assign(f, { deprecatedAt: now(), deprecatedBy: b.by || 'user', wasStatus: was, plan: false });
  if (f.plan) writePlan(p);
  if (b.sid && (b.status === 'developing' || !f.sid)) f.sid = b.sid;
  f.updated = now(); pubProject(p); return f;
}
function upsertNote(p, b) {
  let n = b.id && p.notes.find((x) => x.id === b.id);
  if (!n) { if (!['blocker', 'pivot'].includes(b.kind) || !b.text) throw new Error('note needs kind blocker|pivot and text'); n = { id: id(), kind: b.kind, text: b.text.slice(0, 400), ts: now(), sid: b.sid || null, by: b.by || 'user', resolved: false }; p.notes.push(n); }
  if (b.resolved !== undefined) n.resolved = !!b.resolved;
  pubProject(p); return n;
}
// ---------- the plan: a process DAG the agents draft and the user agrees to before steps run ----------
// A plan step is a ledger feature with plan:true, deps (ids of steps it needs first) and done (what done looks like).
const planSteps = (p) => p.features.filter((f) => f.plan);
function planOrder(p) { // steps in dependency order, each with its level in the DAG
  const steps = planSteps(p), lvl = {}, seen = new Set();
  const level = (f) => { if (lvl[f.id] !== undefined) return lvl[f.id]; if (seen.has(f.id)) return 0; seen.add(f.id); const d = (f.deps || []).map((x) => steps.find((y) => y.id === x)).filter(Boolean); return (lvl[f.id] = d.length ? 1 + Math.max(...d.map(level)) : 0); };
  return steps.map((f) => ({ f, level: level(f) })).sort((a, b) => a.level - b.level);
}
function writePlan(p) {
  if (!p.plan) return;
  const dir = kDir(p), title = (x) => p.features.find((f) => f.id === x)?.title || x;
  const state = p.plan.status === 'agreed' ? `Agreed by the user on ${new Date(p.plan.agreedAt).toISOString().slice(0, 16).replace('T', ' ')} (revision ${p.plan.rev}).` : `DRAFT revision ${p.plan.rev}, proposed by ${p.plan.proposedBy || 'an agent'}. Not agreed: no step may be started yet.`;
  let t = `# ${p.name} — process plan

${state}

This file is maintained by Helm. Change the plan with \`helmctl plan\`, not by editing here.

## Approach

${p.plan.summary || '(no summary)'}

## Steps
`;
  for (const { f } of planOrder(p)) t += `
### ${f.title}
- State: ${f.status === 'implemented' ? 'built' : f.sid ? 'in a worktree' : 'not started'}
- What it is: ${f.def || '—'}
- Done when: ${f.done || '—'}
- Needs first: ${(f.deps || []).map(title).join('; ') || 'nothing'}
`;
  fs.writeFileSync(path.join(dir, 'PLAN.md'), t);
  const idx = path.join(dir, 'INDEX.md'), cur = fs.readFileSync(idx, 'utf8');
  if (!cur.includes('PLAN.md')) fs.writeFileSync(idx, cur.replace(/\n*$/, '\n') + '- PLAN.md — the process plan for this project: steps, order, what done looks like, and whether the user has agreed to it\n');
}
function planAction(p, b) {
  if (b.action === 'start') { // a fresh draft: unstarted steps leave the plan, built and in-flight ones stay
    for (const f of p.features) if (f.plan && f.status === 'potential') f.plan = false;
    p.plan = { status: 'draft', rev: (p.plan?.rev || 0) + 1, summary: String(b.summary || '').slice(0, 3000), proposedBy: b.by || 'agent', ts: now(), agreedAt: null };
  } else if (b.action === 'step') {
    if (!p.plan) throw new Error('Start a plan first: helmctl plan start "<approach in a few sentences>"');
    const steps = p.features, unknown = [], deps = [];
    for (const d of b.deps || []) { const hit = steps.find((f) => f.id === d || f.title.toLowerCase() === String(d).toLowerCase().trim()); if (hit) deps.push(hit.id); else unknown.push(d); }
    if (unknown.length) throw new Error(`Unknown step(s) in --deps: ${unknown.join('; ')}. Add those steps first, and name them exactly.`);
    const f = upsertFeature(p, { id: b.id, title: b.title, def: b.def, done: b.done, deps, plan: true, by: b.by || 'agent' });
    if (deps.includes(f.id)) { f.deps = deps.filter((x) => x !== f.id); }
    if (p.plan.status === 'agreed' && b.by !== 'user') { p.plan.status = 'draft'; p.plan.rev++; p.plan.revised = true; p.plan.proposedBy = b.by || 'agent'; } // an agent changed an agreed plan: it needs agreeing again
  } else if (b.action === 'summary') { if (!p.plan) throw new Error('No plan'); p.plan.summary = String(b.summary || '').slice(0, 3000); }
  else if (b.action === 'agree') { if (!p.plan || !planSteps(p).length) throw new Error('Nothing to agree to yet'); Object.assign(p.plan, { status: 'agreed', agreedAt: now(), revised: false }); }
  else if (b.action === 'unplan') { const f = p.features.find((x) => x.id === b.id); if (f) { f.plan = false; for (const o of p.features) o.deps = (o.deps || []).filter((x) => x !== f.id); } }
  else throw new Error('Unknown plan action');
  writePlan(p); pubProject(p); return { plan: p.plan, steps: planOrder(p).map(({ f, level }) => ({ id: f.id, level, title: f.title, done: f.done, deps: f.deps || [], status: f.status })) };
}
// ---------- the steward and the human items list ----------
// One steward session per project: it runs the worktrees and child sessions, and gathers what needs the person into one list.
const steward = (p) => state.sessions.find((x) => x.projectId === p.id && x.role === 'steward' && !x.archived);
function humanAction(p, b) {
  let h = b.id && p.human.find((x) => x.id === b.id);
  if (!h) {
    if (!b.text?.trim()) throw new Error('A human item needs text: what is needed from the user, in one or two sentences');
    h = { id: id(), text: b.text.trim().slice(0, 600), kind: ['decision', 'action', 'info'].includes(b.kind) ? b.kind : 'decision', sid: b.sid || null, by: b.by || 'user', ts: now(), resolved: false };
    p.human.push(h);
  }
  if (b.resolved !== undefined) {
    Object.assign(h, { resolved: !!b.resolved, resolvedAt: now(), resolvedBy: b.by || 'user' }); if (b.answer?.trim()) h.answer = b.answer.trim().slice(0, 2000);
    // the person's answer goes to the session that asked; with no such session, to the steward
    const src = state.sessions.find((x) => x.id === h.sid && !x.archived && !x.imported), to = src || (p.stewardOff ? null : steward(p));
    if (h.resolved && b.by !== 'agent' && h.answer && to) runTurn(to, `[Answer from the user]\nYou asked: ${h.text}\nTheir answer: ${h.answer}\n\nAct on it.`, 'user');
  }
  pubProject(p); return h;
}
const CLEANUP = `[Cleanup] Tidy this project so the board shows only what is live. Work through it in this order and keep a count of what you did.

1. Sessions (helmctl status): archive every session that is finished and reviewed, abandoned, or superseded (helmctl archive <id>). Archiving is reversible and leaves the worktree and branch alone. Do not archive a session that is running, waiting on the user, or has changes not yet reviewed.
2. Ledger (helmctl ledger): deprecate potential features and plan steps that are obsolete, duplicated, or already covered by something built (helmctl feature deprecated "<title>" --why "<reason>"). Deprecated items are kept and can be restored. Merge near-duplicates by deprecating the weaker one.
3. Blockers and pivots: resolve the ones that no longer hold (helmctl note --resolve <id>). Threads: drop the ones that led nowhere (helmctl thread drop <id>).
4. Human items: resolve the ones already settled (helmctl human --resolve <id>).
5. Anything that cannot be undone is the user's call, not yours: deleting a session or worktree, deleting a branch, discarding uncommitted changes. List each as one human item (helmctl human "<what, and why it looks safe to remove>" --kind decision) and leave it alone.

When unsure whether something is still wanted, leave it and say so. Finish with a short report: archived, deprecated, resolved, dropped, and what you left for the user.`;
const digests = new Map(); // project id -> { lines, timer }: changes batched into one note for the steward
function tellSteward(p, s, line) {
  const st = steward(p); if (!st || st.id === s.id || s.imported || p.follow === false || p.stewardOff) return;
  const d = digests.get(p.id) || { lines: [] }; d.lines.push(line); clearTimeout(d.t);
  d.t = setTimeout(() => { digests.delete(p.id); const cur = steward(p); if (!cur) return;
    runTurn(cur, `[Helm digest] Sessions in this project changed state:\n${d.lines.map((l) => '- ' + l).join('\n')}\n\nFor each: read it if you need to (helmctl read <id>), steer it yourself where you can (helmctl say <id> "..."), and put anything that needs the user on the human items list (helmctl human "..."). Helm already shows the user permission prompts, sessions ready for review and a plan awaiting agreement, so do not add those. Reply in at most two lines.`, 'helm'); }, 15000);
  digests.set(p.id, d);
}

// "Reordered by the latest model": one no-tools call to the CLI's default model, ordering potential features against the mission.
function rerank(p) {
  const pot = p.features.filter((f) => f.status === 'potential'); if (pot.length < 2) throw new Error('Need at least two potential features to reorder');
  if (p.reranking) throw new Error('Already reordering'); p.reranking = true; pubProject(p);
  const prompt = `Mission of the project "${p.name}":\n${p.mission || '(none written yet)'}\n\nImplemented: ${p.features.filter((f) => f.status === 'implemented').map((f) => f.title).join('; ') || 'none'}\nOpen blockers: ${p.notes.filter((n) => n.kind === 'blocker' && !n.resolved).map((n) => n.text).join('; ') || 'none'}\n\nPotential features:\n${pot.map((f) => `${f.id}: ${f.title}${f.def ? ' — ' + f.def : ''}`).join('\n')}\n\nOrder the potential features by how much each advances the mission next, most valuable first. Reply with only a JSON array of objects {"id","why"} where why is at most 12 words.`;
  execFile(BIN.claude, ['-p', prompt, '--output-format', 'json', '--tools', '', '--no-session-persistence'], { cwd: os.tmpdir(), env: cleanEnv(), maxBuffer: 8e6, timeout: 180000 }, (err, out) => {
    p.reranking = false;
    try {
      if (err) throw err;
      const arr = JSON.parse(JSON.parse(out).result.match(/\[[\s\S]*\]/)[0]);
      arr.forEach((r, i) => { const f = p.features.find((x) => x.id === r.id); if (f) { f.rank = i; f.why = String(r.why || '').slice(0, 120); } });
      p.rerankedAt = now(); p.rerankError = null;
    } catch (e) { p.rerankError = brief(e.message, 200); }
    pubProject(p);
  });
}

// ---------- git ----------
function makeWorktree(p, title) {
  const name = `${slug(title)}-${id().slice(0, 4)}`, dir = path.join(DATA, 'worktrees', slug(p.name), name), branch = `helm/${name}`;
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const base = sh('git', ['-C', p.path, 'rev-parse', 'HEAD'], { throw: true });
  sh('git', ['-C', p.path, 'worktree', 'add', '-b', branch, dir, base], { throw: true });
  return { dir, branch, base };
}
const git = (s, ...a) => sh('git', ['-C', s.cwd, ...a]);
const isGit = (s) => s.cwd && fs.existsSync(s.cwd) && !!git(s, 'rev-parse', '--git-dir');
// cumulative per-file line counts against the session's base, including untracked files
function numstat(s) {
  const out = {};
  for (const l of git(s, 'diff', '--numstat', s.base || 'HEAD').split('\n').filter(Boolean)) { const [a, d, f] = l.split('\t'); out[f] = [Number(a) || 0, Number(d) || 0]; }
  for (const f of git(s, 'ls-files', '--others', '--exclude-standard').split('\n').filter(Boolean)) {
    let n = 0; try { const st = fs.statSync(path.join(s.cwd, f)); if (st.size < 2e6) n = fs.readFileSync(path.join(s.cwd, f), 'utf8').split('\n').length; } catch {}
    out[f] = [n, 0];
  }
  return out;
}
function gitInfo(s) {
  if (!s.cwd || !fs.existsSync(s.cwd)) return { missing: true };
  if (!isGit(s)) return { git: false };
  const base = s.base || 'HEAD';
  return { git: true, branch: git(s, 'rev-parse', '--abbrev-ref', 'HEAD'), status: git(s, 'status', '--porcelain'), commits: s.base ? git(s, 'log', '--oneline', `${base}..HEAD`) : '', stat: git(s, 'diff', '--stat', base), diff: git(s, 'diff', base).slice(0, 400000) };
}

// ---------- subroutines: skills of type "subroutine" that Helm runs as fixed steps after a turn changes files ----------
function scanSkillDirs() {
  const roots = [[path.join(ROOT, 'subroutines'), 'helm'], [path.join(HOME, '.claude', 'skills'), 'user'], ...state.projects.map((p) => [path.join(p.path, '.claude', 'skills'), p.name])];
  const out = [];
  for (const [root, scope] of roots) {
    if (!fs.existsSync(root)) continue;
    for (const name of fs.readdirSync(root)) {
      const f = path.join(root, name, 'SKILL.md'); if (!fs.existsSync(f)) continue;
      const txt = fs.readFileSync(f, 'utf8'), fm = txt.match(/^---\n([\s\S]*?)\n---/)?.[1] || '';
      const get = (k) => fm.match(new RegExp(`^${k}:\\s*(.*(?:\\n\\s+.*)*)`, 'm'))?.[1]?.replace(/\s+/g, ' ').replace(/^[>|]-?\s*/, '').replace(/^["']|["']$/g, '').trim() || '';
      out.push({ name: get('name') || name, dirName: name, scope, description: get('description'), type: get('type') || 'skill', path: f, files: fs.readdirSync(path.dirname(f), { recursive: true }).length, modified: fs.statSync(f).mtimeMs, bytes: txt.length });
    }
  }
  return out;
}
function scanSkills() {
  const out = scanSkillDirs(), used = {}, last = {};
  for (const s of state.sessions) for (const [k, n] of Object.entries(s.skills || {})) { used[k] = (used[k] || 0) + n; last[k] = Math.max(last[k] || 0, s.updated); }
  for (const k of out) { k.uses = used[k.name] || used[k.dirName] || 0; k.lastUsed = last[k.name] || last[k.dirName] || 0; k.projects = state.projects.filter((p) => p.subroutines.includes(k.name)).map((p) => p.name); }
  return { skills: out.sort((a, b) => (b.type === 'subroutine') - (a.type === 'subroutine') || b.uses - a.uses || a.name.localeCompare(b.name)) };
}

// ---------- tagging (Jev or a local model): classify each step, then act on the tags ----------
const LABELS = { instructions: 'What happened in this step of a software project?', mode: 'multi', labels: {
  feature: 'A feature or capability was implemented or completed in this step',
  thread: 'A new idea, direction or possible feature was raised but not carried out',
  blocker: 'Work is blocked, failed, or waiting on something or someone',
  pivot: 'The approach or plan was changed from what was intended before' } };
function classify(p, text) {
  return new Promise((ok) => {
    if (p.tagger === 'jev') {
      const script = tilde(state.config.jevPath);
      if (!fs.existsSync(script)) return ok({ error: 'Jev classifier script not found' });
      execFile(BIN.python || 'python3', [script, '--min-prob', '0.6', '--labels-json', JSON.stringify(LABELS), '--text', text.slice(0, 4000)], { timeout: 45000 }, (err, out, serr) => {
        if (err) return ok({ error: brief(serr || err.message, 200) });
        try { const j = JSON.parse(out); ok({ tags: j.labels || [], probs: j.probabilities || {}, by: 'jev', model: j.model }); } catch { ok({ error: 'unreadable Jev reply' }); }
      });
    } else if (p.tagger === 'local') {
      const model = state.config.localTagger || 'gemma3:4b';
      fetch(`${state.config.ollamaHosts[0]}/api/chat`, { method: 'POST', signal: AbortSignal.timeout(60000), body: JSON.stringify({ model, stream: false, format: 'json', think: false, messages: [{ role: 'user', content: `${LABELS.instructions}\nLabels:\n${Object.entries(LABELS.labels).map(([k, v]) => `- ${k}: ${v}`).join('\n')}\n\nText:\n${text.slice(0, 3000)}\n\nReply as JSON: {"feature":0-1,"thread":0-1,"blocker":0-1,"pivot":0-1} giving a probability for each label.` }] }) })
        .then((r) => r.json()).then((j) => { const probs = JSON.parse(j.message.content); ok({ tags: Object.keys(LABELS.labels).filter((k) => probs[k] >= 0.6), probs, by: 'local', model }); })
        .catch((e) => ok({ error: brief(e.message, 200) }));
    } else ok(null);
  });
}

// The standard report every reply ends with: key summary / what changed / what I need from you.
function parseReport(text) {
  const m = String(text || '').match(/(?:^|\n)#{1,4}\s*Key summary\s*\n([\s\S]*?)\n#{1,4}\s*What changed\s*\n([\s\S]*?)\n#{1,4}\s*What I need from you\s*\n([\s\S]*?)(?:\nVERDICT:|$)/i);
  return m ? { summary: m[1].trim(), changed: m[2].trim(), need: m[3].trim() } : null;
}
// ---------- after every turn: step diff → tags → ledger → subroutines → review state ----------
async function afterTurn(s, userText, origin) {
  const p = state.projects.find((x) => x.id === s.projectId); if (!p) return;
  const step = { kind: 'step', n: s.turns, origin, files: [], prompt: origin === 'subroutine' ? userText.split('\n')[0] : brief(userText, 200), summary: s.summary || brief(s.lastText || '', 200) };
  let changed = false;
  if (isGit(s) && s.harness !== 'ollama') {
    const cur = numstat(s), prev = s.numstat || {};
    for (const [f, [a, d]] of Object.entries(cur)) { const [pa, pd] = prev[f] || [0, 0]; if (a !== pa || d !== pd) step.files.push({ f, add: a - pa, del: d - pd, isNew: !prev[f] }); }
    for (const f of Object.keys(prev)) if (!cur[f]) step.files.push({ f, add: 0, del: 0, reverted: true });
    s.numstat = cur; changed = step.files.length > 0;
    s.sig = crypto.createHash('sha1').update(JSON.stringify(cur) + git(s, 'rev-parse', 'HEAD')).digest('hex');
  }
  if (p.tagger !== 'off' && origin !== 'subroutine' && origin !== 'helm' && !s.imported) {
    const c = await classify(p, `Request: ${userText.slice(0, 500)}\n\nResult: ${(s.lastFull || s.lastText || '').slice(0, 1400)}`);
    if (c?.error) step.tagError = c.error;
    else if (c) {
      Object.assign(step, { tags: c.tags, probs: c.probs, taggedBy: c.by });
      // autonomous steps taken on the tags, only when the tagger is confident; each entry records who made it, so it reads as a suggestion
      const sure = (k) => c.tags.includes(k) && (c.probs[k] || 0) >= 0.8;
      if (sure('thread')) p.threads.push({ id: id(), ts: now(), sid: s.id, step: s.turns, text: step.summary || step.prompt, prompt: step.prompt, prob: c.probs.thread, by: c.by });
      if (sure('blocker')) p.notes.push({ id: id(), kind: 'blocker', text: s.needs || step.summary || step.prompt, ts: now(), sid: s.id, by: c.by, prob: c.probs.blocker, resolved: false });
      if (sure('pivot')) p.notes.push({ id: id(), kind: 'pivot', text: step.summary || step.prompt, ts: now(), sid: s.id, by: c.by, prob: c.probs.pivot, resolved: false });
      pubProject(p);
    }
  }
  record(s, step);
  const rpt = origin === 'helm' ? null : parseReport(s.lastFull);
  if (rpt) { // what the session says it needs becomes one human item for that session, kept current
    s.report = { ...rpt, ts: now() };
    const need = /^\W*(nothing|none|n\/a)\b/i.test(rpt.need) || !rpt.need ? '' : rpt.need.slice(0, 900), open = p.human.find((h) => h.reportOf === s.id && !h.resolved);
    if (need && open) Object.assign(open, { text: need, ts: now() });
    else if (need) p.human.push({ id: id(), text: need, kind: 'decision', sid: s.id, by: 'agent', ts: now(), resolved: false, reportOf: s.id });
    else if (open) Object.assign(open, { resolved: true, resolvedAt: now(), resolvedBy: 'agent' });
    pubProject(p);
  }
  if (s.status !== 'idle') { tellSteward(p, s, `${s.id} "${s.title}" is ${s.status === 'error' ? 'failing' : 'stuck'}: ${brief(s.lastError || s.needs || '', 200)}`); return; } // needs / error: leave it visible as it is
  if (changed && origin !== 'subroutine' && p.subroutines.length && s.role !== 'steward') {
    const subs = scanSkillDirs().filter((k) => k.type === 'subroutine' && p.subroutines.includes(k.name));
    for (const k of subs) (queues.get(s.id) || queues.set(s.id, []).get(s.id)).push({ text: `[Subroutine: ${k.name}]\nRun this subroutine now on the work in this worktree. Follow its steps exactly and end with its verdict line.\n\n${fs.readFileSync(k.path, 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '')}`, origin: 'subroutine', name: k.name });
    if (subs.length) return drain(s);
  }
  if (origin === 'subroutine') { const v = (s.lastFull || '').match(/VERDICT:\s*(pass|fail)\b[^\n]*/i); if (v) { s.verdict = { pass: /pass/i.test(v[1]), text: v[0].slice(0, 200), ts: now() }; } }
  if (s.worktree && s.sig && s.sig !== s.reviewedSig && Object.keys(s.numstat || {}).length) { s.status = 'review'; }
  if (origin !== 'helm' && (s.status === 'review' || s.by === 'agent')) tellSteward(p, s, `${s.id} "${s.title}" finished a step${s.status === 'review' ? ' and has changes ready for the user to review' : ''}${s.verdict ? ` (${s.verdict.text})` : ''}: ${brief(s.summary || s.lastText || '', 240)}`);
  pubSession(s);
}

// Helm's own reading of the always-allowed list, applied when a session asks for permission.
// Claude Code still asks for some covered commands (chained ones, paths outside the worktree), so Helm answers those itself.
function alwaysAllowed(tool, input) {
  const rules = state.config.allowRules || [];
  if (rules.includes(tool)) return true;
  if (tool !== 'Bash' || typeof input?.command !== 'string') return false;
  const cmd = input.command;
  if (/[`<>]|\$\(/.test(cmd.replace(/\s-o\s/g, ' ').replace(/2>&1|2>\/dev\/null/g, ''))) return false; // substitutions and redirects are never auto-allowed
  const pre = rules.map((r) => r.match(/^Bash\((.+?)\s*\*\)$/)?.[1]).filter(Boolean);
  const parts = cmd.split(/&&|\|\||;|\||\n/).map((x) => x.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((part) => pre.some((p) => part === p || part.startsWith(p + ' ')));
}

// ---------- harness adapters ----------
const procs = new Map(), queues = new Map(), permits = new Map(); // permits: id -> {sid, resolve}
// Environment for a spawned Claude Code process. With billing set to "login" (the default) the API key is withheld,
// so the CLI uses the signed-in Claude subscription; otherwise a key in the environment would silently win.
function cleanEnv(extra = {}, keepKey = false) {
  const env = { ...process.env, ...extra }; delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT;
  if (!keepKey && state.config.billing !== 'apiKey') { delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN; }
  return env;
}
function drain(s) { const q = queues.get(s.id); if (q?.length && !procs.has(s.id)) { const n = q.shift(); runTurn(s, n.text, n.origin, n.name); } }
function finishTurn(s, status, err, userText, origin) {
  procs.delete(s.id);
  for (const [pid, pm] of permits) if (pm.sid === s.id) { pm.resolve({ allow: false, message: 'The session ended before this was answered.' }); permits.delete(pid); }
  s.pending = []; s.status = status; s.updated = now();
  if (err) { s.lastError = err; record(s, { kind: 'error', text: err }); }
  pubSession(s);
  if (status === 'stopped') return;
  afterTurn(s, userText || '', origin || 'user').catch((e) => record(s, { kind: 'error', text: `after-turn: ${e.message}` })).finally(() => { if (s.status !== 'running') drain(s); });
}
function runTurn(s, text, origin = 'user', name) {
  if (procs.has(s.id)) { (queues.get(s.id) || queues.set(s.id, []).get(s.id)).push({ text, origin, name }); record(s, { kind: 'queued', text: brief(text, 200) }); return; }
  s.status = 'running'; s.turns = (s.turns || 0) + 1; s.updated = now(); s.lastError = null; s.needs = ''; s.denied = [];
  record(s, origin === 'subroutine' ? { kind: 'subroutine', name } : { kind: 'user', text, origin });
  pubSession(s);
  const done = (status, err) => finishTurn(s, status, err, text, origin);
  try { (s.harness === 'ollama' ? runOllama : s.harness === 'opencode' ? runOpencode : runClaude)(s, text, done); }
  catch (e) { done('error', e.message); }
}
function lines(stream, onLine) {
  let buf = '';
  stream.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) onLine(l); } });
  stream.on('end', () => { if (buf.trim()) onLine(buf); });
}

// what every Claude session is told about where it is
function helmPrompt(s, p) {
  const kg = kDir(null), kp = kDir(p);
  let t = `You are running inside Helm, in the project "${p.name}"${s.role === 'steward' ? ' as its steward' : s.worktree ? `, in your own git worktree on branch ${s.branch}` : ''}.\n`;
  if (p.mission) t += `\nProject mission (the user's words; the reference for what matters):\n${p.mission}\n`;
  t += `\nShared knowledge: read ${kp}/INDEX.md (this project) and ${kg}/INDEX.md (global) before substantial work. To keep something for later sessions, write a short Markdown note in the project folder and add one line for it to that INDEX.md.\n`;
  t += `\nEnd every turn with a report under exactly these three headings, in this order, and nothing after it except a subroutine's VERDICT line:\n## Key summary\n(two to four lines: the outcome, and how you checked it)\n## What changed\n(files, ledger entries, sessions started; or "Nothing")\n## What I need from you\n(one bullet per decision, approval or input you need from the user; or "Nothing")\nHelm shows this report to the user as a card and puts the third section on their list of things to do, so write each need so it can be answered without reading the rest. Replies render as Markdown: tables, task lists and fenced code with a language are shown properly; ==double equals== highlights the one thing the user must not miss; a quote block starting with [!note], [!warning], [!done] or [!question] renders as a coloured callout; file paths in backticks open in the user's preview pane.\n`;
  if (s.role !== 'steward') t += `\nIf you need something only the user can give (a decision, an approval, information, access), record it with \`helmctl human "<what you need, concretely>"\` so it reaches them through the project's steward, then carry on with whatever does not depend on it.\n`;
  t += `\nThe \`helmctl\` command is available (run \`helmctl help\`). Use it to: start a child session in its own worktree when a piece of work deserves its own branch (\`helmctl spawn "<objective>"\`); record what you built (\`helmctl feature implemented "<title>" --def "<one line>"\`), ideas you raised but did not do (\`helmctl feature potential ...\`), and blockers or changes of plan (\`helmctl note blocker|pivot "<text>"\`). Record these as they happen; the user reads the ledger, not your transcript. Run one helmctl command per shell call (no loops or chaining): single helmctl commands run without a permission prompt.\n`;
  if (p.plan) {
    t += `\nProcess plan: ${p.plan.status === 'agreed' ? `agreed by the user (revision ${p.plan.rev})` : 'DRAFT, not yet agreed by the user'}. The full plan is ${kp}/PLAN.md.\n`;
    const f = p.features.find((x) => x.id === s.featureId);
    if (f?.plan) t += `Your step in the plan: "${f.title}". ${f.def || ''}\nDone when: ${f.done || '(not stated: say what you took as done)'}\nStay inside this step. If the step turns out wrong or needs something the plan lacks, stop and record it with \`helmctl note pivot "<what and why>"\` rather than widening the work.\n`;
  }
  if (s.role === 'steward') t += `\nThe plan comes before the work. When asked to plan, or when there is no agreed plan and the user asks for substantial work: draft the process plan with \`helmctl plan start "<approach>"\` then one \`helmctl plan step "<title>" --def "<what>" --done "<what done looks like, checkable>" --deps "<step title>;<step title>"\` per step, in dependency order; check it with \`helmctl plan show\`; then stop and ask the user to agree to it in Helm. Keep steps few (3 to 9), each one worktree's worth of work. Only the user can agree. Once agreed, start a step with \`helmctl spawn "<objective>" --feature <step id>\`; Helm refuses steps whose dependencies are not built. Changing an agreed plan sends it back to draft for the user.\n`;
  if (s.role === 'steward') t += `\nYou are the steward of this project: the one agent the user talks to about it. The user can also enter any session and speak to it directly; that is fine, and you still keep the whole picture. Your job: (1) run the work through worktree sessions, not by hand; (2) keep one list of what needs the user, the human items (\`helmctl human "<what you need from them, concretely>" --kind decision|action|info\`, and \`helmctl human --resolve <id>\` when it is settled). Gather needs from every session into that list rather than leaving them scattered in transcripts, merge duplicates, and never ask in chat alone for something that belongs on the list; (3) when Helm sends you a digest of session changes, steer what you can yourself and escalate only what truly needs the user; (4) report results, not activity: what is built and checked, what is in flight, what is waiting on the user.\nYou do not edit code in this checkout. You keep the ledger true (\`helmctl ledger\`), start and steer worktree sessions (\`helmctl status\`, \`spawn\`, \`say\`, \`read\`), and tell the user plainly what is ready for their review, blocked, or drifting from the mission.\n`;
  return t;
}
function runClaude(s, text, done) {
  if (!BIN.claude) throw new Error('claude CLI not found on PATH');
  const p = proj(s.projectId);
  const args = ['-p', text, '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', s.perm === 'default' ? 'manual' : s.perm || 'auto'];
  if (s.model) args.push('--model', s.model);
  if (s.budget > 0) args.push('--max-budget-usd', String(s.budget));
  args.push('--allowedTools', 'Bash(helmctl *)', ...(state.config.allowRules || []), ...(s.allow || []));
  if (s.role === 'steward') args.push('--disallowedTools', 'Edit', 'Write', 'NotebookEdit');
  if (s.harnessSid) { args.push('--resume', s.harnessSid); if (s.forkOnResume) args.push('--fork-session'); }
  else args.push('--name', `helm: ${s.title}`);
  const pk = packPrompt(s.packs);
  args.push('--append-system-prompt', helmPrompt(s, p) + (pk.text ? '\n' + pk.text : ''));
  for (const d of new Set([kDir(null), kDir(p), ...pk.dirs])) args.push('--add-dir', d);
  const henv = { HELM_API: API, HELM_SESSION: s.id, HELM_PROJECT: p.id };
  args.push('--mcp-config', JSON.stringify({ mcpServers: { helm: { command: process.execPath, args: [path.join(ROOT, 'server', 'permit-mcp.mjs')], env: henv } } }), '--permission-prompt-tool', 'mcp__helm__approve');
  const child = spawn(BIN.claude, args, { cwd: s.cwd, env: cleanEnv({ ...henv, PATH: `${CTL}:${process.env.PATH}` }), stdio: ['ignore', 'pipe', 'pipe'] });
  procs.set(s.id, child);
  let stderr = '', gotResult = false;
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  lines(child.stdout, (l) => {
    let m; try { m = JSON.parse(l); } catch { return; }
    const parent = m.parent_tool_use_id || null;
    if (m.type === 'system' && m.subtype === 'init') { s.harnessSid = m.session_id; s.forkOnResume = false; s.modelFull = m.model; s.billedTo = m.apiKeySource && m.apiKeySource !== 'none' ? 'apiKey' : 'login'; save(); }
    else if (m.type === 'system' && m.subtype === 'post_turn_summary') { s.summary = m.status_detail || s.summary; s.needs = m.needs_action || ''; }
    else if (m.type === 'stream_event') { const d = m.event?.delta; if (m.event?.type === 'content_block_delta' && d?.type === 'text_delta' && !parent) emit({ type: 'delta', sid: s.id, text: d.text }); }
    else if (m.type === 'assistant') {
      for (const b of m.message?.content || []) {
        if (b.type === 'text' && b.text.trim()) { if (!parent) { s.lastText = brief(b.text, 240); s.lastFull = b.text.slice(-4000); } record(s, { kind: 'text', text: b.text, parent }); }
        else if (b.type === 'tool_use') {
          const sub = b.name === 'Task' || b.name === 'Agent';
          record(s, { kind: 'tool', id: b.id, name: b.name, input: sub ? b.input : brief(b.input, 1500), path: b.input?.file_path || b.input?.path || null, skill: b.name === 'Skill' ? b.input?.skill : null, parent, sub });
          s.tools = s.tools || {}; s.tools[b.name] = (s.tools[b.name] || 0) + 1;
          if (b.name === 'Skill' && b.input?.skill) { s.skills = s.skills || {}; s.skills[b.input.skill] = (s.skills[b.input.skill] || 0) + 1; }
          const fp = b.input?.file_path; if (fp && /^(Edit|Write|NotebookEdit)$/.test(b.name)) { const ext = path.extname(fp).slice(1) || 'other'; s.exts = s.exts || {}; s.exts[ext] = (s.exts[ext] || 0) + 1; }
          if (sub) s.agents = (s.agents || 0) + 1;
        }
      }
    } else if (m.type === 'user') {
      const c = m.message?.content;
      for (const b of Array.isArray(c) ? c : []) if (b.type === 'tool_result') { const out = Array.isArray(b.content) ? b.content.map((x) => x.text || '').join('\n') : b.content; record(s, { kind: 'tool_result', id: b.tool_use_id, error: !!b.is_error, text: brief(out || '', 1500), parent }); }
    } else if (m.type === 'rate_limit_event') { rateLimit = { ...m.rate_limit_info, at: now() }; emit({ type: 'rate', rateLimit }); }
    else if (m.total_cost_usd !== undefined || m.type === 'result') {
      gotResult = true;
      s.cost = (s.cost || 0) + (m.total_cost_usd || 0);
      const u = m.usage || {};
      s.tokOut = (s.tokOut || 0) + (u.output_tokens || 0); s.tokIn = (s.tokIn || 0) + (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
      const den = [...new Set((m.permission_denials || []).map((d) => d.tool_name))].filter((t) => !/^mcp__helm__/.test(t));
      record(s, { kind: 'result', cost: m.total_cost_usd, ms: m.duration_ms, stop: m.stop_reason || m.subtype, isError: !!m.is_error, denials: den });
      if (m.subtype === 'error_max_budget_usd') s.needs = `Budget cap of $${s.budget} reached`;
    }
  });
  child.on('error', (e) => done('error', e.message));
  child.on('close', (code, sig) => {
    if (sig) return done('stopped');
    if (code !== 0 && !gotResult) return done('error', stderr.trim() || `claude exited ${code}`);
    done(s.needs && /budget|blocked/i.test(s.needs) ? 'needs' : 'idle');
  });
}
// Local / open models through Ollama: plain chat (no tools) — cheap scouting, drafting, summarising.
function runOllama(s, text, done) {
  const host = s.host || state.config.ollamaHosts[0];
  const hist = readEvents(s.id).filter((e) => e.kind === 'user' || (e.kind === 'text' && !e.parent)).map((e) => ({ role: e.kind === 'user' ? 'user' : 'assistant', content: e.text }));
  const p = proj(s.projectId), pk = packPrompt(s.packs), sys = (p.mission ? `Project mission:\n${p.mission}\n\n` : '') + pk.text;
  const ac = new AbortController(); procs.set(s.id, ac);
  (async () => {
    const r = await fetch(`${host}/api/chat`, { method: 'POST', signal: ac.signal, body: JSON.stringify({ model: s.model, messages: [...(sys ? [{ role: 'system', content: sys }] : []), ...hist], stream: true, think: false }) });
    if (!r.ok) throw new Error(`Ollama ${r.status}: ${brief(await r.text(), 300)}`);
    let full = '', buf = ''; const dec = new TextDecoder();
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true }); let i;
      while ((i = buf.indexOf('\n')) >= 0) { const j = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); const t = j.message?.content || ''; if (t) { full += t; emit({ type: 'delta', sid: s.id, text: t }); } if (j.done) { s.tokOut = (s.tokOut || 0) + (j.eval_count || 0); s.tokIn = (s.tokIn || 0) + (j.prompt_eval_count || 0); } }
    }
    s.lastText = brief(full, 240); s.lastFull = full.slice(-4000); s.summary = ''; record(s, { kind: 'text', text: full }); record(s, { kind: 'result', cost: 0 });
    done('idle');
  })().catch((e) => done(e.name === 'AbortError' ? 'stopped' : 'error', e.name === 'AbortError' ? null : e.message));
}
// opencode: model-agnostic coding harness (any provider/model, incl. local). Untested lane.
function runOpencode(s, text, done) {
  if (!BIN.opencode) throw new Error('opencode CLI not found on PATH');
  const args = ['run', '--format', 'json', '--dir', s.cwd]; if (s.model) args.push('-m', s.model); if (s.harnessSid) args.push('-s', s.harnessSid); if (s.perm === 'bypassPermissions') args.push('--auto');
  args.push(s.harnessSid ? text : `${helmPrompt(s, proj(s.projectId))}\n---\n\n${text}`);
  const child = spawn(BIN.opencode, args, { cwd: s.cwd, env: cleanEnv({ HELM_API: API, HELM_SESSION: s.id, HELM_PROJECT: s.projectId, PATH: `${CTL}:${process.env.PATH}` }, true), stdio: ['ignore', 'pipe', 'pipe'] });
  procs.set(s.id, child);
  let stderr = ''; child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  lines(child.stdout, (l) => {
    let m; try { m = JSON.parse(l); } catch { return; }
    if (m.sessionID && !s.harnessSid) { s.harnessSid = m.sessionID; save(); }
    const pt = m.part || {};
    if (m.type === 'text' && pt.text) { s.lastText = brief(pt.text, 240); s.lastFull = pt.text.slice(-4000); record(s, { kind: 'text', text: pt.text }); }
    else if (m.type === 'tool_use') { record(s, { kind: 'tool', id: pt.callID || pt.id, name: pt.tool, input: brief(pt.state?.input || {}, 1500) }); s.tools = s.tools || {}; s.tools[pt.tool] = (s.tools[pt.tool] || 0) + 1; if (pt.state?.status) record(s, { kind: 'tool_result', id: pt.callID || pt.id, error: pt.state.status === 'error', text: brief(pt.state.output || pt.state.error || '', 1500) }); }
    else if (m.type === 'step_finish') { s.cost = (s.cost || 0) + (pt.cost || 0); s.tokOut = (s.tokOut || 0) + (pt.tokens?.output || 0); }
    else if (m.type === 'error') record(s, { kind: 'error', text: brief(m.error?.data?.message || m.error || m, 500) });
  });
  child.on('error', (e) => done('error', e.message));
  child.on('close', (code, sig) => { if (sig) return done('stopped'); if (code !== 0) return done('error', stderr.trim() || `opencode exited ${code}`); record(s, { kind: 'result', cost: 0 }); done('idle'); });
}

// ---------- sessions ----------
function createSession(b) {
  const p = proj(b.projectId);
  if (b.by === 'agent') { // the plain API agents use; bounded so a loop cannot fan out without limit
    if (state.sessions.filter((x) => x.status === 'running').length >= state.config.maxRunning) throw new Error(`Helm is at its limit of ${state.config.maxRunning} running sessions; wait for one to finish`);
    let depth = 0, cur = b.parentId; while (cur && depth < 5) { cur = state.sessions.find((x) => x.id === cur)?.parentId; depth++; }
    if (depth > 2) throw new Error('Child sessions can be nested two levels deep at most');
  }
  if (b.role === 'steward' && p.stewardOff) throw new Error('The steward is switched off for this project');
  if (b.role === 'steward') { const m = state.sessions.find((x) => x.projectId === p.id && x.role === 'steward' && !x.archived); if (m) { if (b.prompt?.trim()) runTurn(m, b.prompt.trim()); return m; } }
  const harness = b.harness || 'claude', parent = b.parentId && state.sessions.find((x) => x.id === b.parentId);
  const title = (b.title || (b.role === 'steward' ? `${p.name} steward` : b.prompt) || 'Untitled').split('\n')[0].slice(0, 60);
  const s = { id: id(), title, projectId: p.id, harness, model: b.model || (harness === 'claude' ? parent?.model || state.config.defaultModel : ''), perm: b.perm || state.config.defaultPerm,
    packs: b.packs || parent?.packs || [], parentId: parent?.id || null, host: b.host || null, role: b.role || null, budget: Number(b.budget) || 0, featureId: b.featureId || null, by: b.by || 'user',
    status: 'idle', created: now(), updated: now(), cost: 0, cwd: p.path, pending: [] };
  if (s.featureId) { // a plan step runs only once the plan is agreed and the steps it needs are built
    const f = p.features.find((x) => x.id === s.featureId);
    if (f?.plan) {
      if (p.plan?.status !== 'agreed') throw new Error('The plan is not agreed yet. The user agrees to it in Helm before any step starts.');
      const waiting = (f.deps || []).map((x) => p.features.find((y) => y.id === x)).filter((d) => d && d.status !== 'implemented');
      if (waiting.length && !b.force) throw new Error(`This step needs these built first: ${waiting.map((d) => d.title).join('; ')}`);
    }
  }
  if (b.worktree !== false && p.git && harness !== 'ollama' && s.role !== 'steward') { const wt = makeWorktree(p, title); Object.assign(s, { cwd: wt.dir, branch: wt.branch, base: wt.base, worktree: true }); }
  state.sessions.push(s);
  if (s.featureId) { const f = p.features.find((x) => x.id === s.featureId); if (f) { f.status = 'developing'; f.sid = s.id; pubProject(p); } }
  if (parent) record(parent, { kind: 'spawned', child: s.id, title: s.title });
  pubSession(s);
  if (b.prompt?.trim()) runTurn(s, b.prompt.trim());
  return s;
}
function stopSession(s) { queues.delete(s.id); const pr = procs.get(s.id); if (!pr) return; if (pr.abort) pr.abort(); else pr.kill('SIGINT'); }
function archiveSession(s, removeWorktree) {
  stopSession(s); s.archived = true;
  if (removeWorktree && s.worktree && !s.imported && fs.existsSync(s.cwd)) { sh('git', ['-C', proj(s.projectId).path, 'worktree', 'remove', s.cwd], { throw: true }); s.worktreeRemoved = true; } // refuses if dirty; branch is kept
  pubSession(s);
}

// Deleting: a session goes with the child sessions under it; a worktree Helm made is removed from disk (its branch is kept).
const ownWorktree = (s) => s.worktree && !s.imported && s.cwd && s.cwd.startsWith(path.join(DATA, 'worktrees') + path.sep) && fs.existsSync(s.cwd);
function withChildren(list) { const out = [...list]; for (let i = 0; i < out.length; i++) for (const c of state.sessions) if (c.parentId === out[i].id && !out.includes(c)) out.push(c); return out; }
function deleteSessions(list, force) {
  const all = withChildren(list), dirty = [];
  for (const s of all) if (ownWorktree(s)) { const d = git(s, 'status', '--porcelain'); if (d) dirty.push({ title: s.title, branch: s.branch, files: d.split('\n').length }); }
  if (dirty.length && !force) return { needForce: true, dirty, count: all.length };
  for (const s of all) {
    stopSession(s);
    if (ownWorktree(s)) { const repo = sh('git', ['-C', s.cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir']); sh('git', ['-C', path.dirname(repo), 'worktree', 'remove', '--force', s.cwd], { throw: true }); }
    fs.rmSync(logFile(s.id), { force: true }); queues.delete(s.id);
    for (const p of state.projects) for (const f of p.features) if (f.sid === s.id) { f.sid = null; if (f.status === 'developing') f.status = 'potential'; }
  }
  state.sessions = state.sessions.filter((s) => !all.includes(s)); save();
  return { ok: true, count: all.length };
}

// ---------- import: bring recent, most-used Claude Code sessions onto the map ----------
function importSessions(n = 5) {
  const cc = path.join(HOME, '.claude', 'projects'), since = now() - 30 * 864e5, cands = [];
  for (const d of fs.existsSync(cc) ? fs.readdirSync(cc) : []) {
    let files = []; try { files = fs.readdirSync(path.join(cc, d)); } catch { continue; }
    for (const f of files) if (f.endsWith('.jsonl')) { const full = path.join(cc, d, f), st = fs.statSync(full); if (st.mtimeMs > since && st.size > 20000) cands.push({ full, size: st.size, mtime: st.mtimeMs, sid: f.replace('.jsonl', '') }); }
  }
  const have = new Set(state.sessions.map((s) => s.importedFrom).filter(Boolean)), ours = new Set(state.sessions.map((s) => s.harnessSid).filter(Boolean)), scored = [];
  for (const c of cands.sort((a, b) => b.size - a.size).slice(0, 40)) {
    if (have.has(c.sid) || ours.has(c.sid)) continue;
    // read the tail only: large transcripts are tens of MB
    const fd = fs.openSync(c.full, 'r'), len = Math.min(c.size, 3e6), buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, c.size - len); fs.closeSync(fd);
    const evs = []; let cwd = '', title = '', prompts = 0, model = '';
    for (const l of buf.toString('utf8').split('\n').slice(1)) {
      let m; try { m = JSON.parse(l); } catch { continue; }
      if (m.cwd) cwd = m.cwd; if (m.type === 'custom-title' || m.type === 'ai-title') title = m.customTitle || m.aiTitle || m.title || title;
      if (m.isSidechain || !m.message) continue;
      const ts = Date.parse(m.timestamp) || c.mtime, cont = m.message.content;
      if (m.type === 'user') {
        if (typeof cont === 'string') { if (!cont.startsWith('<')) { prompts++; evs.push({ kind: 'user', text: brief(cont, 4000), ts }); } }
        else for (const b of cont || []) { if (b.type === 'text' && !b.text.startsWith('<')) { prompts++; evs.push({ kind: 'user', text: brief(b.text, 4000), ts }); } else if (b.type === 'tool_result') evs.push({ kind: 'tool_result', id: b.tool_use_id, error: !!b.is_error, text: brief(Array.isArray(b.content) ? b.content.map((x) => x.text || '').join('\n') : b.content || '', 600), ts }); }
      } else if (m.type === 'assistant') { model = m.message.model || model; for (const b of cont || []) { if (b.type === 'text' && b.text.trim()) evs.push({ kind: 'text', text: b.text, ts }); else if (b.type === 'tool_use') { const sub = b.name === 'Task' || b.name === 'Agent'; evs.push({ kind: 'tool', id: b.id, name: b.name, input: sub ? b.input : brief(b.input, 600), path: b.input?.file_path || null, skill: b.name === 'Skill' ? b.input?.skill : null, sub, ts }); } } }
    }
    if (prompts && cwd && fs.existsSync(cwd)) scored.push({ ...c, evs, cwd, title, prompts, model });
  }
  const out = [];
  for (const c of scored.sort((a, b) => b.prompts - a.prompts).slice(0, n)) {
    const top = sh('git', ['-C', c.cwd, 'rev-parse', '--show-toplevel']), common = top && sh('git', ['-C', c.cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir']);
    const home = common && path.basename(common) === '.git' ? path.dirname(common) : top || c.cwd; // a worktree maps back to its repository
    const p = addProject({ path: home }), evs = c.evs.slice(-500);
    const s = { id: id(), title: (c.title || evs.find((e) => e.kind === 'user')?.text || 'Imported session').split('\n')[0].slice(0, 60), projectId: p.id, harness: 'claude', model: '', modelFull: c.model, perm: state.config.defaultPerm, packs: [],
      status: 'idle', created: evs[0]?.ts || c.mtime, updated: c.mtime, cost: 0, cwd: c.cwd, pending: [], imported: true, importedFrom: c.sid, harnessSid: c.sid, forkOnResume: true, turns: c.prompts,
      branch: top ? sh('git', ['-C', c.cwd, 'rev-parse', '--abbrev-ref', 'HEAD']) : null, worktree: !!top && fs.realpathSync(top) !== fs.realpathSync(home),
      agents: evs.filter((e) => e.sub).length, lastText: brief([...evs].reverse().find((e) => e.kind === 'text')?.text || '', 240) };
    for (const e of evs) { if (e.kind === 'tool') { s.tools = s.tools || {}; s.tools[e.name] = (s.tools[e.name] || 0) + 1; if (e.skill) { s.skills = s.skills || {}; s.skills[e.skill] = (s.skills[e.skill] || 0) + 1; } } }
    fs.writeFileSync(logFile(s.id), evs.map((e) => JSON.stringify(e)).join('\n') + '\n');
    state.sessions.push(s); pubSession(s); out.push(s);
  }
  return out;
}

// ---------- skill scout: once a week, read how the work actually went and propose skills that would speed it up ----------
// Proposals are drafts in data/skill-proposals; nothing reaches ~/.claude/skills until the user installs it.
const PROPOSALS = path.join(DATA, 'skill-proposals'), GLOBAL_SKILLS = path.join(HOME, '.claude', 'skills');
state.scout = state.scout || { last: 0, running: false, note: '' }; state.scout.running = false;
function scoutDigest(days = 7) {
  const since = now() - days * 864e5; let t = `# How the last ${days} days of work went (from Helm's session logs)\n`;
  for (const s of state.sessions.filter((x) => x.updated > since && !x.imported)) {
    const evs = readEvents(s.id).filter((e) => e.ts > since), pn = state.projects.find((p) => p.id === s.projectId)?.name || '?';
    const asks = evs.filter((e) => e.kind === 'user' && e.origin !== 'helm' && e.origin !== 'agent'), permits = evs.filter((e) => e.kind === 'permit' && !e.auto), errs = evs.filter((e) => e.kind === 'error' || (e.kind === 'tool_result' && e.error));
    if (!asks.length && !permits.length) continue;
    t += `\n## ${pn} / ${s.title} (${s.role || 'worktree'}, ${s.turns || 0} turns, $${(s.cost || 0).toFixed(2)})\n`;
    if (asks.length) t += `What the user asked, in order:\n${asks.map((e) => '- ' + brief(e.text.replace(/\s+/g, ' '), 320)).join('\n')}\n`;
    if (permits.length) t += `Permission prompts the user had to answer: ${permits.map((e) => { try { return e.tool + ': ' + brief(JSON.parse(e.input).command || e.input, 110); } catch { return e.tool; } }).join(' | ')}\n`;
    if (errs.length) t += `Errors and failed tool calls: ${errs.length}. Examples: ${errs.slice(0, 3).map((e) => brief((e.text || '').replace(/\s+/g, ' '), 140)).join(' | ')}\n`;
    const tools = Object.entries(s.tools || {}).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, n]) => `${k}×${n}`).join(', '); if (tools) t += `Tools: ${tools}. Skills fired: ${Object.keys(s.skills || {}).join(', ') || 'none'}.\n`;
  }
  t += `\n# Skills that already exist (do not duplicate)\n${scanSkillDirs().map((k) => `- ${k.name}: ${brief(k.description, 140)}`).join('\n')}\n`;
  return t;
}
function runScout(manual) {
  if (state.scout.running) throw new Error('The skill scout is already running');
  if (!BIN.claude) throw new Error('claude CLI not found');
  fs.mkdirSync(PROPOSALS, { recursive: true });
  const work = path.join(DATA, 'scout'); fs.mkdirSync(work, { recursive: true }); // the scout runs here, so it may read the digest
  const digest = path.join(work, 'digest.md'); fs.writeFileSync(digest, scoutDigest());
  Object.assign(state.scout, { running: true, started: now(), note: '' }); save(); emit({ type: 'scout' });
  const prompt = `You are Helm's skill scout. Read ${digest}: it shows what the user asked for across their projects in the last week, the permission prompts they had to answer, and where things failed.\n\nFind what would have made that week faster: an instruction the user gave more than once, a multi-step procedure repeated across sessions, a correction they kept making, a check they kept asking for. Propose at most three new skills, and only where the digest shows the pattern at least twice. Proposing nothing is a good outcome when the evidence is thin.\n\nFor each proposal create ${PROPOSALS}/<kebab-name>/SKILL.md with YAML frontmatter (name, description: one or two sentences saying when to use it, written so an agent can tell whether it applies) and a body of concrete steps in the imperative. If it should run automatically after file changes add \`type: subroutine\` to the frontmatter. End each file with a section "## Why this was proposed" quoting the specific requests from the digest that show the pattern, with project and session names.\n\nDo not duplicate a skill listed at the end of the digest; if an existing one nearly fits, say so in your reply instead. Write only inside ${PROPOSALS}. Reply with one line per proposal (name: what it speeds up) or "No proposals this week" and why.`;
  execFile(BIN.claude, ['-p', prompt, '--output-format', 'json', '--permission-mode', 'acceptEdits', '--tools', 'Read', 'Write', 'Glob', 'Grep', '--add-dir', PROPOSALS, '--no-session-persistence'], { cwd: work, env: cleanEnv(), maxBuffer: 16e6, timeout: 900000 }, (err, out) => {
    let note = ''; try { if (err) throw err; const j = JSON.parse(out); note = j.result || ''; state.scout.cost = j.total_cost_usd; } catch (e) { note = 'Scout failed: ' + brief(e.message, 300); }
    Object.assign(state.scout, { running: false, last: now(), note: brief(note, 1500), manual: !!manual }); save(); emit({ type: 'scout' });
  });
}
function proposals() {
  if (!fs.existsSync(PROPOSALS)) return [];
  return fs.readdirSync(PROPOSALS).filter((n) => fs.existsSync(path.join(PROPOSALS, n, 'SKILL.md'))).map((n) => { const f = path.join(PROPOSALS, n, 'SKILL.md'), txt = fs.readFileSync(f, 'utf8'), fm = txt.match(/^---\n([\s\S]*?)\n---/)?.[1] || ''; return { name: n, description: fm.match(/^description:\s*(.*)$/m)?.[1]?.replace(/^["']|["']$/g, '') || '', subroutine: /^type:\s*subroutine/m.test(fm), text: txt, created: fs.statSync(f).mtimeMs, installed: fs.existsSync(path.join(GLOBAL_SKILLS, n)) }; });
}
// Weekly, on Monday morning (never Sunday), when switched on in Settings.
setInterval(() => { const d = new Date(); if (state.config.scoutWeekly && !state.scout.running && d.getDay() === 1 && d.getHours() >= 9 && now() - (state.scout.last || 0) > 6 * 864e5) { try { runScout(false); } catch {} } }, 30 * 60e3);

// ---------- models, profile ----------
async function scanModels() {
  const out = [['fable', 'Claude Fable 5.2', 'frontier'], ['opus', 'Claude Opus 5.5', 'strong'], ['sonnet', 'Claude Sonnet 5.5', 'balanced'], ['haiku', 'Claude Haiku 5.5', 'fast']].map(([model, label, tier]) => ({ harness: 'claude', model, label, tier, tools: true, available: !!BIN.claude }));
  for (const host of state.config.ollamaHosts) {
    try {
      const r = await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(1500) });
      for (const m of (await r.json()).models || []) { if (/embed/.test(m.name)) continue; out.push({ harness: 'ollama', model: m.name, host, label: m.name, tier: 'local', tools: false, available: true, note: `${(m.size / 1e9).toFixed(1)} GB · chat only` }); }
    } catch { out.push({ harness: 'ollama', model: '', host, label: `Ollama @ ${host}`, tier: 'local', available: false, note: 'unreachable' }); }
  }
  const spend = {};
  for (const s of state.sessions) { const k = `${s.harness}:${s.model}`; spend[k] = spend[k] || { cost: 0, sessions: 0 }; spend[k].cost += s.cost || 0; spend[k].sessions++; }
  return { models: out, spend, rateLimit, jev: fs.existsSync(tilde(state.config.jevPath)) };
}
function profile() {
  const day = (t) => new Date(t).toISOString().slice(0, 10), days = {}, tools = {}, exts = {}, skills = {}, byProject = {};
  let cost = 0, turns = 0, agents = 0;
  for (const s of state.sessions) {
    if (!s.imported) { const d = day(s.created); days[d] = days[d] || { helm: 0, claude: 0 }; days[d].helm++; }
    cost += s.cost || 0; turns += s.turns || 0; agents += s.agents || 0;
    for (const [k, n] of Object.entries(s.tools || {})) tools[k] = (tools[k] || 0) + n;
    for (const [k, n] of Object.entries(s.exts || {})) exts[k] = (exts[k] || 0) + n;
    for (const [k, n] of Object.entries(s.skills || {})) skills[k] = (skills[k] || 0) + n;
    const pn = state.projects.find((x) => x.id === s.projectId)?.name || '?'; byProject[pn] = (byProject[pn] || 0) + 1;
  }
  const cc = path.join(HOME, '.claude', 'projects'), since = now() - 120 * 864e5;
  if (fs.existsSync(cc)) for (const d of fs.readdirSync(cc)) { let files = []; try { files = fs.readdirSync(path.join(cc, d)); } catch { continue; } for (const f of files) if (f.endsWith('.jsonl')) { const m = fs.statSync(path.join(cc, d, f)).mtimeMs; if (m > since) { const k = day(m); days[k] = days[k] || { helm: 0, claude: 0 }; days[k].claude++; } } }
  return { days, tools, exts, skills, byProject, cost, turns, agents, sessions: state.sessions.length, journal: state.journal, shipped: state.projects.flatMap((p) => p.features.filter((f) => f.status === 'implemented').map((f) => ({ project: p.name, title: f.title, ts: f.updated || f.ts }))).sort((a, b) => b.ts - a.ts).slice(0, 40) };
}

// ---------- access ----------
function tailnet() {
  if (!BIN.tailscale) return null;
  const ip = sh(BIN.tailscale, ['ip', '-4']).split('\n')[0]; if (!/^100\./.test(ip)) return null;
  let name = ''; try { name = JSON.parse(sh(BIN.tailscale, ['status', '--json'])).Self.DNSName.replace(/\.$/, ''); } catch {}
  return { ip, name };
}
const TS = tailnet();
const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !req.headers['x-forwarded-for'];
const authed = (req) => isLocal(req) || (req.headers.cookie || '').split(/;\s*/).includes(`helm=${TOKEN}`);

// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png' };
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const body = (req) => new Promise((ok, bad) => { let b = ''; req.on('data', (d) => { b += d; if (b.length > 5e6) req.destroy(); }); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch { bad(new Error('Bad JSON')); } }); });

async function api(req, res, url) {
  const p = url.pathname, m = req.method, seg = p.split('/').filter(Boolean);
  if (p === '/api/pair' && m === 'POST') {
    const b = await body(req);
    if (!pairing || now() > pairing.exp || ++pairing.tries > 5) { pairing = null; return json(res, 403, { error: 'No active pairing code. Create one on the Mac.' }); }
    if (String(b.code) !== pairing.code) return json(res, 403, { error: 'Wrong code' });
    pairing = null;
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': `helm=${TOKEN}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict` });
    return res.end('{"ok":true}');
  }
  if (!authed(req)) return json(res, 401, { error: 'pair' });
  if (m !== 'GET') { const o = req.headers.origin; if (o && new URL(o).host !== req.headers.host) return json(res, 403, { error: 'cross-origin' }); }

  if (p === '/api/stream') { res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' }); res.write(': hi\n\n'); clients.add(res); req.on('close', () => clients.delete(res)); return; }
  if (p === '/api/state') return json(res, 200, { projects: state.projects, sessions: state.sessions, packs: state.packs, config: state.config, rateLimit, local: isLocal(req), host: os.hostname(), knowledgeRoot: kRoot(), queues: Object.fromEntries([...queues].map(([k, v]) => [k, v.length])) });
  if (p === '/api/projects' && m === 'POST') return json(res, 200, addProject(await body(req)));
  if (seg[1] === 'projects' && seg[2]) {
    const pr = proj(seg[2]);
    if (m === 'DELETE' && !seg[3]) { const r = deleteSessions(state.sessions.filter((x) => x.projectId === pr.id), url.searchParams.get('force') === '1'); if (r.needForce) return json(res, 200, r); state.projects = state.projects.filter((x) => x.id !== pr.id); save(); emit({ type: 'reload' }); return json(res, 200, r); }
    const b = m === 'POST' ? await body(req) : {};
    if (seg[3] === 'update') { for (const k of ['mission', 'tagger', 'subroutines', 'name', 'follow', 'stewardOff']) if (k in b) pr[k] = b[k]; pubProject(pr); return json(res, 200, pr); }
    if (seg[3] === 'features' && m === 'POST') return json(res, 200, upsertFeature(pr, b));
    if (seg[3] === 'features' && m === 'DELETE') { pr.features = pr.features.filter((f) => f.id !== seg[4]); pubProject(pr); return json(res, 200, { ok: true }); }
    if (seg[3] === 'notes' && m === 'POST') return json(res, 200, upsertNote(pr, b));
    if (seg[3] === 'human' && m === 'POST') return json(res, 200, humanAction(pr, b));
    if (seg[3] === 'cleanup' && m === 'POST') { if (pr.stewardOff) throw new Error('Cleanup is done by the steward. Turn the steward on for this project first.'); return json(res, 200, createSession({ projectId: pr.id, role: 'steward', prompt: CLEANUP })); }
    if (seg[3] === 'threads' && m === 'POST') { // promote a thread to a potential feature, or dismiss it
      const t = pr.threads.find((x) => x.id === b.id); if (!t) throw new Error('No such thread');
      pr.threads = pr.threads.filter((x) => x.id !== t.id);
      if (b.promote) upsertFeature(pr, { title: (b.title || t.text).slice(0, 90), def: `From a thread in step ${t.step}: ${t.prompt}`, status: 'potential', sid: t.sid, by: t.by }); else pubProject(pr);
      return json(res, 200, { ok: true });
    }
    if (seg[3] === 'plan' && m === 'POST') { if (b.action === 'agree' && req.headers['x-helm-ui'] !== '1') throw new Error('Only the user can agree to the plan, in the Helm window'); return json(res, 200, planAction(pr, b)); }
    if (seg[3] === 'rerank') { rerank(pr); return json(res, 200, { ok: true }); }
    if (seg[3] === 'tag') { const c = await classify(pr.tagger === 'off' ? { ...pr, tagger: 'jev' } : pr, String(b.text || '')); return json(res, 200, c || {}); }
    if (seg[3] === 'knowledge') return json(res, 200, { global: { dir: kDir(null), files: kList(kDir(null)) }, project: { dir: kDir(pr), files: kList(kDir(pr)) } });
  }
  if (p === '/api/knowledge/file') { const f = path.resolve(url.searchParams.get('path') || ''); if (!f.startsWith(kRoot() + path.sep)) throw new Error('Outside the knowledge folder'); return json(res, 200, { text: fs.readFileSync(f, 'utf8').slice(0, 200000) }); }
  if (p === '/api/sessions' && m === 'POST') return json(res, 200, createSession(await body(req)));
  if (p === '/api/import' && m === 'POST') return json(res, 200, importSessions(Math.min(Number((await body(req)).n) || 5, 10)));
  if (p === '/api/permits' && m === 'POST') { // called by the permission tool inside a session; held until answered
    if (!isLocal(req)) throw new Error('local only');
    const b = await body(req), s = sess(b.sid), pid = id();
    if (alwaysAllowed(b.tool, b.input)) { record(s, { kind: 'permit', id: pid, tool: b.tool, input: brief(b.input, 3000), auto: true }); return json(res, 200, { allow: true }); }
    const pm = { id: pid, tool: b.tool, input: brief(b.input, 3000), ts: now() };
    s.pending = [...(s.pending || []), pm]; s.status = 'needs'; s.needs = `Wants to use ${b.tool}`; record(s, { kind: 'permit', id: pid, tool: b.tool, input: pm.input }); pubSession(s);
    req.setTimeout(0); res.setTimeout(0);
    const d = await new Promise((resolve) => permits.set(pid, { sid: s.id, resolve }));
    s.pending = (s.pending || []).filter((x) => x.id !== pid);
    if (procs.has(s.id)) { s.status = s.pending.length ? 'needs' : 'running'; if (!s.pending.length) s.needs = ''; }
    record(s, { kind: 'permit_answer', id: pid, allow: d.allow }); pubSession(s);
    return json(res, 200, d);
  }
  if (seg[1] === 'permits' && seg[2] && m === 'POST') {
    const b = await body(req), pm = permits.get(seg[2]); if (!pm) throw new Error('Already answered or expired');
    if (b.allow && b.always) { const s = sess(pm.sid), t = s.pending.find((x) => x.id === seg[2])?.tool; if (t && /^[\w-]+$/.test(t)) s.allow = [...new Set([...(s.allow || []), t])]; }
    permits.delete(seg[2]); pm.resolve({ allow: !!b.allow, message: b.message }); return json(res, 200, { ok: true });
  }
  if (seg[1] === 'sessions' && seg[2]) {
    const s = sess(seg[2]);
    if (!seg[3] && m === 'GET') return json(res, 200, { session: s, events: readEvents(s.id) });
    if (!seg[3] && m === 'DELETE') { const r = deleteSessions([s], url.searchParams.get('force') === '1'); if (r.ok) emit({ type: 'reload' }); return json(res, 200, r); }
    if (seg[3] === 'prompt' && m === 'POST') { const b = await body(req); if (!b.text?.trim()) throw new Error('Empty prompt'); if (s.status === 'review') s.status = 'idle'; runTurn(s, b.text.trim(), b.from ? 'agent' : 'user'); return json(res, 200, { ok: true }); }
    if (seg[3] === 'stop' && m === 'POST') { stopSession(s); return json(res, 200, { ok: true }); }
    if (seg[3] === 'git' && m === 'GET') return json(res, 200, gitInfo(s));
    if (seg[3] === 'reviewed' && m === 'POST') { const b = await body(req); s.reviewedSig = s.sig; s.status = 'idle'; if (b.implemented && s.featureId) upsertFeature(proj(s.projectId), { id: s.featureId, status: 'implemented' }); record(s, { kind: 'reviewed' }); pubSession(s); return json(res, 200, { ok: true }); }
    if (seg[3] === 'archive' && m === 'POST') { archiveSession(s, (await body(req)).removeWorktree); return json(res, 200, { ok: true }); }
    if (seg[3] === 'update' && m === 'POST') { const b = await body(req); for (const k of ['title', 'model', 'perm', 'packs', 'archived', 'budget']) if (k in b) s[k] = b[k]; pubSession(s); return json(res, 200, s); }
  }
  if (p === '/api/skills') return json(res, 200, scanSkills());
  if (p === '/api/scout' && m === 'GET') return json(res, 200, { scout: state.scout, weekly: state.config.scoutWeekly, proposals: proposals() });
  if (p === '/api/scout/run' && m === 'POST') { runScout(true); return json(res, 200, { ok: true }); }
  if (seg[1] === 'scout' && seg[2] === 'proposal' && seg[3]) {
    const name = seg[3]; if (!/^[a-z0-9][a-z0-9-]*$/.test(name) || !proposals().some((x) => x.name === name)) throw new Error('No such proposal');
    if (m === 'DELETE') { fs.rmSync(path.join(PROPOSALS, name), { recursive: true }); return json(res, 200, { ok: true }); }
    if (m === 'POST') { // install globally: the user's click, from the Helm window
      if (req.headers['x-helm-ui'] !== '1') throw new Error('Installing a skill is done by the user in the Helm window');
      const dest = path.join(GLOBAL_SKILLS, name); if (fs.existsSync(dest)) throw new Error(`A skill named ${name} already exists in ~/.claude/skills`);
      fs.cpSync(path.join(PROPOSALS, name), dest, { recursive: true }); fs.rmSync(path.join(PROPOSALS, name), { recursive: true }); return json(res, 200, { ok: true, path: dest });
    }
  }
  if (p === '/api/skill') { const f = url.searchParams.get('path'); if (!scanSkillDirs().some((k) => k.path === f)) throw new Error('Unknown skill'); return json(res, 200, { text: fs.readFileSync(f, 'utf8') }); }
  if (p === '/api/models') return json(res, 200, await scanModels());
  if (p === '/api/profile') return json(res, 200, profile());
  if (p === '/api/journal' && m === 'POST') { const b = await body(req); if (!b.text?.trim()) throw new Error('Empty'); state.journal.push({ id: id(), ts: now(), text: b.text.trim(), tag: (b.tag || '').trim() }); save(); return json(res, 200, { ok: true }); }
  if (seg[1] === 'journal' && m === 'DELETE') { state.journal = state.journal.filter((j) => j.id !== seg[2]); save(); return json(res, 200, { ok: true }); }
  if (p === '/api/packs' && m === 'POST') { const b = await body(req); let pk = state.packs.find((x) => x.id === b.id); if (!pk) { pk = { id: id(), created: now() }; state.packs.push(pk); } Object.assign(pk, { name: b.name || 'Untitled pack', notes: b.notes || '', paths: (b.paths || []).map((x) => x.trim()).filter(Boolean) }); pk.missing = pk.paths.filter((x) => !fs.existsSync(tilde(x))); save(); emit({ type: 'packs', packs: state.packs }); return json(res, 200, pk); }
  if (seg[1] === 'packs' && m === 'DELETE') { state.packs = state.packs.filter((x) => x.id !== seg[2]); save(); emit({ type: 'packs', packs: state.packs }); return json(res, 200, { ok: true }); }
  if (p === '/api/config' && m === 'POST') {
    const b = await body(req), ok = ['defaultModel', 'defaultPerm', 'maxRunning', 'projectsRoot', 'knowledgeRoot', 'ollamaHosts', 'jevPath', 'localTagger', 'newTagger', 'newSubroutines', 'allowRules', 'scoutWeekly', 'billing'];
    if ('allowRules' in b && !(Array.isArray(b.allowRules) && b.allowRules.every((r) => /^[A-Za-z_]\w*(\(.+\))?$/.test(r)))) throw new Error('Each allow rule is a tool name, optionally with a pattern, e.g. WebFetch or Bash(curl *)');
    if ('projectsRoot' in b && !fs.existsSync(tilde(b.projectsRoot))) throw new Error(`Projects root does not exist: ${b.projectsRoot}`);
    for (const k of ok) if (k in b) state.config[k] = b[k];
    save(); return json(res, 200, state.config);
  }
  if (p === '/api/about') return json(res, 200, { root: ROOT, data: DATA, port: PORT, node: process.version, claude: BIN.claude, opencode: BIN.opencode, tailnet: TS, commit: sh('git', ['-C', ROOT, 'log', '-1', '--format=%h %s']), keyInEnv: !!process.env.ANTHROPIC_API_KEY, billing: state.config.billing, jev: fs.existsSync(tilde(state.config.jevPath)), knowledgeExists: fs.existsSync(kRoot()), started: STARTED });
  if (p === '/api/devices') {
    if (m === 'POST') { if (!isLocal(req)) throw new Error('Create pairing codes on the Mac itself'); pairing = { code: String(crypto.randomInt(100000, 999999)), exp: now() + 5 * 60e3, tries: 0 }; }
    return json(res, 200, { tailnet: TS, port: PORT, url: TS ? `http://${TS.name || TS.ip}:${PORT}` : null, pairing: isLocal(req) && pairing && now() < pairing.exp ? pairing : null });
  }
  if (p === '/api/file' || p === '/api/raw') { // file preview: anything under the home folder or a temp folder, never dot-folders or dot-files
    let f = tilde(url.searchParams.get('path') || '').replace(/:\d+(:\d+)?$/, ''); const cwd = url.searchParams.get('cwd') || '';
    f = path.resolve(path.isAbsolute(f) ? f : path.join(cwd && path.isAbsolute(cwd) ? cwd : HOME, f));
    if (!fs.existsSync(f)) throw new Error(`No such file: ${f}`);
    f = fs.realpathSync(f);
    const okRoot = [HOME, '/tmp', '/private/tmp', os.tmpdir()].some((r) => f === r || f.startsWith(fs.realpathSync(r) + path.sep) || f.startsWith(r + path.sep));
    if (!okRoot || path.relative(HOME, f).split(path.sep).some((x) => x.startsWith('.') && x !== '..' && f.startsWith(HOME))) throw new Error('That location is not available for preview');
    const st = fs.statSync(f), ext = path.extname(f).slice(1).toLowerCase(), IMG = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
    if (st.isDirectory()) return json(res, 200, { path: f, kind: 'dir', items: fs.readdirSync(f).filter((n) => !n.startsWith('.')).slice(0, 300).map((n) => ({ name: n, dir: fs.statSync(path.join(f, n), { throwIfNoEntry: false })?.isDirectory() || false })) });
    if (p === '/api/raw') { if (!IMG[ext]) throw new Error('Only images are served raw'); res.writeHead(200, { 'content-type': IMG[ext], 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'cache-control': 'no-cache' }); return fs.createReadStream(f).pipe(res); }
    if (IMG[ext] && ext !== 'svg') return json(res, 200, { path: f, kind: 'image', bytes: st.size, modified: st.mtimeMs });
    if (st.size > 1.5e6) return json(res, 200, { path: f, kind: 'big', bytes: st.size, modified: st.mtimeMs });
    const buf = fs.readFileSync(f); if (buf.subarray(0, 4000).includes(0)) return json(res, 200, { path: f, kind: 'binary', bytes: st.size, modified: st.mtimeMs });
    return json(res, 200, { path: f, kind: ext === 'svg' ? 'svg' : 'text', ext, text: buf.toString('utf8'), bytes: st.size, modified: st.mtimeMs });
  }
  if (p === '/api/browse') {
    const dir = path.resolve(tilde(url.searchParams.get('path') || HOME));
    const items = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => !d.name.startsWith('.')).map((d) => ({ name: d.name, dir: d.isDirectory() || (d.isSymbolicLink() && !!fs.statSync(path.join(dir, d.name), { throwIfNoEntry: false })?.isDirectory()) })).sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name)).slice(0, 400);
    return json(res, 200, { path: dir, parent: path.dirname(dir), git: fs.existsSync(path.join(dir, '.git')), items });
  }
  json(res, 404, { error: 'Not found' });
}

const HOSTS = new Set(['127.0.0.1', 'localhost', ...(TS ? [TS.ip, TS.name, TS.name.split('.')[0]] : []), ...(process.env.HELM_HOSTNAMES || '').split(',')].filter(Boolean).map((h) => `${h}:${PORT}`));
const handler = (req, res) => {
  // Host allowlist: blocks DNS-rebinding pages from reaching the unauthenticated loopback API.
  if (!HOSTS.has(req.headers.host)) { res.writeHead(421); return res.end('Unknown host'); }
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/')) return api(req, res, url).catch((e) => json(res, 400, { error: e.message }));
  let f = url.pathname === '/' ? '/index.html' : url.pathname;
  if (!authed(req) && f === '/index.html') f = '/pair.html';
  const file = path.join(WEB, path.normalize(f));
  if (!file.startsWith(WEB) || !fs.existsSync(file)) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
};
// Listen on loopback and, when present, the tailnet address only — never the LAN.
for (const host of ['127.0.0.1', ...(TS && !process.env.HELM_NO_TAILNET ? [TS.ip] : []), ...(process.env.HELM_BIND ? [process.env.HELM_BIND] : [])]) {
  const srv = http.createServer(handler); srv.requestTimeout = 0; srv.headersTimeout = 0;
  srv.listen(PORT, host, () => console.log(`helm listening on http://${host}:${PORT}`)).on('error', (e) => console.error(`helm: cannot listen on ${host}:${PORT}: ${e.message}`));
}
kDir(null); for (const p of state.projects) kDir(p);
setInterval(() => emit({ type: 'ping' }), 25000);
