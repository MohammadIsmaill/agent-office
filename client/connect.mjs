#!/usr/bin/env node
// Seats your coding agents (Orchestrator, Claude Code or Codex) in your shared office.
//
//   node office-connect.mjs <site> <room> <key> [--tasks] [--progress] [--project NAME]
//
// With Orchestrator it runs one read-only command, `ao session ls`. Without it, it looks at when your
// recent Claude Code and Codex session files last changed, and with --tasks also reads their folder names.
// It sends each agent's name and whether it is working. Task titles are sent only with --tasks, and pull request status and last active
// time only with --progress. It never sends messages or code, and nothing on the site can reach your agents.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

const [site, room, key, ...flags] = process.argv.slice(2);
const secret = /^[\w-]{22,64}$/;
let url;
try { url = new URL('/api/agents', site); } catch {}
if (!url || !(url.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(url.hostname)) || !secret.test(room ?? '') || !secret.test(key ?? '')) {
  console.error('Copy the whole command from "My agents" in the office.');
  process.exit(1);
}
const tasks = flags.includes('--tasks'), progress = flags.includes('--progress');
const project = flags.includes('--project') ? flags[flags.indexOf('--project') + 1] : null;
const APP = '/Applications/Agent Orchestrator.app/Contents/Resources/daemon/ao';
const AO = process.env.OFFICE_AO || [APP, join(homedir(), APP), join(homedir(), '.local/bin/ao')].find((p) => existsSync(p)) || 'ao';
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AO_')));

/*CLEAN*/
const list = () => new Promise((ok, no) => execFile(AO, ['session', 'ls', ...(project ? ['--project', project] : []), '--json'], { env: ENV, timeout: 10_000, maxBuffer: 8 << 20 },
  (e, out) => { if (e) return no(new Error('Could not read your sessions. Is Orchestrator open?')); try { ok(JSON.parse(out).data); } catch { no(new Error('Could not understand the session list.')); } }));
// Without Orchestrator: sessions written to in the last 3 hours, newest first.
const CLAUDE = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects'), CODEX = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
const ids = new Map(), folders = new Map();
async function folderOf(file) { // the session's folder name, from the start of its file
  if (folders.has(file)) return folders.get(file);
  const f = await open(file); let name = '';
  try { const { buffer, bytesRead } = await f.read(Buffer.alloc(1 << 17), 0, 1 << 17, 0); const m = buffer.toString('utf8', 0, bytesRead).match(/"cwd":("(?:[^"\\]|\\.)*")/); if (m) name = basename(JSON.parse(m[1]).replace(/\\/g, '/')); } catch {} finally { await f.close(); }
  if (name) folders.set(file, name);
  return name;
}
async function local() {
  const dirs = async (d) => (await readdir(d, { withFileTypes: true }).catch(() => [])).filter((x) => x.isDirectory()).map((x) => join(d, x.name));
  const deep = async (d, n) => n ? (await Promise.all((await dirs(d)).sort().slice(-3).map((x) => deep(x, n - 1)))).flat() : [d]; // Codex: year/month/day, latest few
  const found = [];
  for (const [harness, list] of [['claude-code', await dirs(CLAUDE)], ['codex', await deep(CODEX, 3)]]) for (const d of list) for (const name of await readdir(d).catch(() => [])) {
    if (!name.endsWith('.jsonl') || name.startsWith('agent-')) continue;
    const file = join(d, name), at = (await stat(file).catch(() => null))?.mtimeMs ?? 0;
    if (Date.now() - at < 3 * 3600_000) found.push({ harness, file, at });
  }
  const out = [];
  for (const { harness, file, at } of found.sort((a, b) => b.at - a.at)) {
    const folder = tasks || project ? await folderOf(file).catch(() => '') : '';
    if (project && folder !== project) continue;
    if (!ids.has(file)) ids.set(file, ids.size + 1);
    const active = Date.now() - at < 120_000;
    out.push({ id: `local-${ids.get(file)}`, harness, displayName: folder && `Working in ${folder}`, activity: active ? 'active' : 'idle', status: active ? 'working' : 'idle', lastActivityAt: new Date(at).toISOString() });
    if (out.length === 12) break;
  }
  return out;
}
let source = null; // once Orchestrator has answered, keep to it
async function sessions() {
  if (source !== 'local') try { const all = await list(); source = 'orchestrator'; return all; } catch (e) { if (source) throw e; }
  const all = await local();
  if (all.length) source = 'local';
  else if (!source) throw new Error('No agents found. Open Orchestrator, or start Claude Code or Codex on this computer.');
  return all;
}
const stateOf = (s) => {
  const both = `${s.status} ${s.activity}`;
  if (/input|blocked|waiting|stuck|turn_failed|attention/.test(both)) return 'needs';
  return s.activity === 'active' || s.status === 'working' ? 'working' : 'idle';
};
const over = (s) => s.isTerminated || s.activity === 'exited' || /^(terminated|merged|done|completed|exited)$/.test(s.status);

const ago = (iso) => { const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000)); return m < 2 ? 'just now' : m < 60 ? `${m} minutes ago` : m < 2880 ? `${Math.round(m / 60)} hour${Math.round(m / 60) === 1 ? '' : 's'} ago` : `${Math.round(m / 1440)} days ago`; };
const CI = { failing: 'checks failing', passing: 'checks passing', pending: 'checks running' };
const REVIEW = { approved: 'approved', changes_requested: 'changes requested', pending: 'waiting for review', required: 'waiting for review', review_required: 'waiting for review' };
const progressOf = (s) => [...(s.prs ?? []).toSorted((a, b) => b.number - a.number).slice(0, 3).map((p) => `Pull request #${Number(p.number)}${[CI[p.ci], REVIEW[p.review]].filter(Boolean).map((x) => `, ${x}`).join('')}.`), ...((s.prs?.length ?? 0) > 3 ? [`${s.prs.length - 3} more pull request${s.prs.length === 4 ? "" : "s"}.`] : []), `Last active ${ago(s.lastActivityAt)}.`].join(' ');

let last = '';
async function tick() {
  let line;
  try {
    const seen = new Set(), agents = [];
    for (const s of (await sessions()).filter((x) => !over(x))) {
      let id = Number(String(s.id).match(/(\d+)$/)?.[1] ?? 1); while (seen.has(id)) id += 1000; seen.add(id);
      const state = stateOf(s);
      agents.push({ id, name: `${{ 'claude-code': 'Claude', codex: 'Codex' }[s.harness] ?? 'Agent'} ${id}`, task: tasks ? clean(s.displayName || 'Untitled task', 110) : { working: 'Busy', idle: 'On a break', needs: 'Needs input' }[state], state, status: progress ? clean(String(s.status ?? '').replace(/_/g, ' ').replace(/^ci /, 'CI '), 30) : '', update: progress ? progressOf(s) : '', asleep: state === 'idle' && Date.now() - Date.parse(s.lastActivityAt) > 90 * 60_000 });
    }
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room, key, agents: agents.slice(0, 30) }), signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`The office said: ${(await res.text()).slice(0, 80)}`);
    line = `${Math.min(agents.length, 30)} agents seated${source === 'local' ? ' from Claude Code and Codex' : ''}. ${tasks ? 'Task titles are shared.' : 'Task titles are private.'}${progress ? ' Progress is shared.' : ''} Press Ctrl-C to stop.`;
  } catch (e) { line = `${e.name === 'Error' ? e.message : 'Could not reach the office.'} Trying again.`; }
  if (line !== last) console.log(last = line);
  setTimeout(tick, 5000);
}
tick();
