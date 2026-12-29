#!/usr/bin/env node
// Seats your coding agents (Orchestrator, Claude Code or Codex) in your shared office.
//
//   node office-connect.mjs <site> <room> <key> [--tasks] [--progress] [--share-requests] [--project NAME] [--name YOUR-NAME]
//
// While that runs, an agent on this computer can ask its office for something and get the answer back:
//
//   node office-connect.mjs ask approval "Deploy the new checkout?"      (or: review, question)
//   node office-connect.mjs answer <id>        wait for an answer that has not come yet
//   node office-connect.mjs cancel <id>        withdraw a request
//
// With Orchestrator it runs one read-only command, `ao session ls`. Without it, it looks at when your
// recent Claude Code and Codex session files last changed, and with --tasks also reads their folder names.
// It sends each agent's name and whether it is working. Task titles are sent only with --tasks, and pull request status and last active
// time only with --progress. It never sends messages or code.
// A request is sent only when an agent makes one. Only you can answer it, friends can read its words only
// with --share-requests, and nothing on the site can start, message or change an agent.

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Requests travel through small files in a private folder, so agents never need the room or the key.
const HOME = join(homedir(), '.agent-office'), BOX = join(HOME, 'requests'), BEAT = join(HOME, 'connected');
const file = (id, end) => join(BOX, `${id}.${end}.json`);
const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const saveJson = (p, x) => { writeFileSync(`${p}.tmp`, JSON.stringify(x), { mode: 0o600 }); renameSync(`${p}.tmp`, p); };
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const connected = () => { try { return Date.now() - statSync(BEAT).mtimeMs < 30_000; } catch { return false; } };

const drop = (id) => { for (const end of ['ask', 'seen', 'answer']) rmSync(file(id, end), { force: true }); };
const KINDS = ['approval', 'review', 'question'];
async function agentSide([verb, ...rest]) { // exit codes: 0 yes or answered, 1 no, 2 could not ask, 3 no answer yet
  const at = rest.indexOf('--wait'), seconds = at >= 0 ? Math.max(0, Math.min(3600, Number(rest.splice(at, 2)[1]) || 0)) : 90, fail = (text) => { console.error(text); return 2; };
  let id = rest[0];
  if (verb === 'ask') {
    const [kind, ...words] = rest, text = words.join(' ').trim();
    if (!KINDS.includes(kind) || !text) return fail('Use: ask approval|review|question "What you need"');
    if (!connected()) return fail('The office is not connected on this computer, so nobody was asked. Ask in your own chat instead.');
    mkdirSync(BOX, { recursive: true, mode: 0o700 });
    id = randomBytes(6).toString('hex');
    saveJson(file(id, 'ask'), { id, kind, text: text.slice(0, 2000), at: Date.now(), session: process.env.AO_SESSION_ID ?? '', claude: process.env.CLAUDE_CODE_SESSION_ID ?? '', cwd: process.cwd() });
    for (let i = 0; i < 30 && !existsSync(file(id, 'seen')); i++) await wait(500);
    if (!existsSync(file(id, 'seen'))) { drop(id); return fail('No office picked this up. It may only be showing another project. Ask in your own chat instead.'); }
  }
  if (!/^[a-f0-9]{12}$/.test(id ?? '') || !existsSync(file(id, 'ask'))) return fail('There is no open request with that id.');
  if (verb === 'cancel') { drop(id); console.log('Withdrawn.'); return 0; }
  const until = Date.now() + seconds * 1000; let reply;
  for (;;) { reply = readJson(file(id, 'answer')); if (reply?.verdict || Date.now() >= until) break; await wait(500); }
  if (reply?.verdict) {
    console.log({ approved: 'APPROVED by the office owner.', declined: 'DECLINED by the office owner.', answered: 'ANSWERED by the office owner.' }[reply.verdict] ?? 'Unclear answer.');
    if (reply.note) console.log(`Their note: ${reply.note}`);
    return ['approved', 'answered'].includes(reply.verdict) ? 0 : 1;
  }
  const friends = [reply?.good && `${reply.good} said it looks good`, reply?.look && `${reply.look} asked for another look`].filter(Boolean).join(', ');
  console.log(`NO ANSWER YET. This is not an approval.${friends ? ` Friends in the office: ${friends}. Only the owner can decide.` : ''}\nKeep waiting with: node ${fileURLToPath(import.meta.url)} answer ${id}`);
  return 3;
}
if (['ask', 'answer', 'cancel'].includes(process.argv[2])) process.exit(await agentSide(process.argv.slice(2)));

const [site, room, key, ...flags] = process.argv.slice(2);
const secret = /^[\w-]{22,64}$/;
let url;
try { url = new URL('/api/agents', site); } catch {}
if (!url || !(url.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(url.hostname)) || !secret.test(room ?? '') || !secret.test(key ?? '')) {
  console.error('Copy the whole command from "My agents" in the office.');
  process.exit(1);
}
const shareAsks = flags.includes('--share-requests');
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
async function cwdOf(file) { // the session's folder, from the start of its file
  if (folders.has(file)) return folders.get(file);
  const f = await open(file); let name = '';
  try { const { buffer, bytesRead } = await f.read(Buffer.alloc(1 << 17), 0, 1 << 17, 0); const m = buffer.toString('utf8', 0, bytesRead).match(/"cwd":("(?:[^"\\]|\\.)*")/); if (m) name = JSON.parse(m[1]); } catch {} finally { await f.close(); }
  if (name) folders.set(file, name);
  return name;
}
const folderOf = async (file) => basename((await cwdOf(file)).replace(/\\/g, '/'));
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
    out.push({ id: `local-${ids.get(file)}`, file, harness, displayName: folder && `Working in ${folder}`, activity: active ? 'active' : 'idle', status: active ? 'working' : 'idle', lastActivityAt: new Date(at).toISOString() });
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

// ---------- requests ----------
const DAY = 24 * 3600_000, SHOWN_FOR = 20_000; // an answered request stays on the map for a moment
async function matchOf(ask, all) { // which agent on the map made this request?
  const exact = all.find((s) => (ask.session && s.id === ask.session) || (ask.claude && s.file && basename(s.file, '.jsonl') === ask.claude));
  if (exact || ask.session || ask.claude) return exact;
  for (const s of all) if (s.file && s.harness === 'codex' && await cwdOf(s.file).catch(() => '') === ask.cwd) return s;
}
async function openAsks(all) {
  let names = []; try { names = readdirSync(BOX).filter((n) => /^[a-f0-9]{12}\.ask\.json$/.test(n)); } catch {}
  const out = [];
  for (const n of names) {
    const ask = readJson(join(BOX, n)); if (!ask || !KINDS.includes(ask.kind) || typeof ask.text !== 'string') continue;
    const reply = readJson(file(ask.id, 'answer'));
    if (Date.now() - ask.at > DAY) { drop(ask.id); continue; }
    if (reply?.verdict && Date.now() - reply.at > SHOWN_FOR) continue;
    const by = await matchOf(ask, all);
    if (!by && project) continue; // another project's agent: not part of this office
    out.push({ ask, by });
  }
  return out.sort((a, b) => a.ask.at - b.ask.at).slice(0, 20);
}
const post = (path, body) => fetch(new URL(path, url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room, key, ...body }), signal: AbortSignal.timeout(8000) });
let asked = 0;
// the server forgets names when it restarts, so remember this office's name here (one per room)
const NAMES = join(HOME, 'names.json'), slot = room.slice(0, 8), names = readJson(NAMES) ?? {};
let myName = (flags.includes('--name') ? String(flags[flags.indexOf('--name') + 1] ?? '') : '').slice(0, 24) || names[slot] || '';
async function introduce() {
  const res = await post('/api/name', { name: Buffer.byteLength(myName) > 60 ? '' : myName }); if (!res.ok) return;
  const { name } = await res.json(); if (typeof name === 'string' && name && name !== names[slot]) { names[slot] = myName = name; saveJson(NAMES, names); }
}
async function deliver(asks) {
  if (!asks.length && !asked) return;
  const res = await post('/api/asks', { asks: asks.map(({ ask, agent }) => ({ id: ask.id, agent, kind: ask.kind, text: clean(ask.text, 300) || 'No details given.', shared: shareAsks })) });
  if (!res.ok) return; asked = asks.length;
  for (const { ask } of asks) if (existsSync(file(ask.id, 'ask')) && !existsSync(file(ask.id, 'seen'))) saveJson(file(ask.id, 'seen'), {});
  for (const a of (await res.json()).answers ?? []) {
    if (!asks.some(({ ask }) => ask.id === a.id) || !existsSync(file(a.id, 'ask')) || readJson(file(a.id, 'answer'))?.verdict) continue;
    saveJson(file(a.id, 'answer'), { verdict: ['approved', 'declined', 'answered'].includes(a.verdict) ? a.verdict : '', note: String(a.note ?? '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').slice(0, 400), good: Number(a.good) || 0, look: Number(a.look) || 0, at: Date.now() });
  }
}

let last = '';
async function tick() {
  let line;
  try {
    const seen = new Set(), agents = [];
    const all = (await sessions()).filter((x) => !over(x)), asks = await openAsks(all), number = new Map();
    for (const s of all) {
      let id = Number(String(s.id).match(/(\d+)$/)?.[1] ?? 1); while (seen.has(id)) id += 1000; seen.add(id); number.set(s, id);
      const state = stateOf(s);
      agents.push({ id, name: `${{ 'claude-code': 'Claude', codex: 'Codex' }[s.harness] ?? 'Agent'} ${id}`, task: tasks ? clean(s.displayName || 'Untitled task', 110) : { working: 'Busy', idle: 'On a break', needs: 'Needs input' }[state], state, status: progress ? clean(String(s.status ?? '').replace(/_/g, ' ').replace(/^ci /, 'CI '), 30) : '', update: progress ? progressOf(s) : '', asleep: state === 'idle' && Date.now() - Date.parse(s.lastActivityAt) > 90 * 60_000 });
    }
    agents.splice(30);
    const seated = new Set(agents.map((a) => a.id)); let extra = 9000;
    for (const a of asks) { // someone we cannot place still gets a chair while they wait
      a.agent = number.get(a.by); if (seated.has(a.agent)) continue;
      if (agents.length >= 30) agents.pop();
      a.agent = ++extra; agents.push({ id: a.agent, name: `Agent ${extra - 9000}`, task: 'Asking for something', state: 'idle', status: '', update: '', asleep: false });
    }
    const res = await post('/api/agents', { agents });
    if (!res.ok) throw new Error(`The office said: ${(await res.text()).slice(0, 80)}`);
    writeFileSync(BEAT, '', { mode: 0o600 });
    await deliver(asks); await introduce();
    line = `${agents.length} agents seated${source === 'local' ? ' from Claude Code and Codex' : ''}. ${tasks ? 'Task titles are shared.' : 'Task titles are private.'}${progress ? ' Progress is shared.' : ''} Press Ctrl-C to stop.`;
  } catch (e) { line = `${e.name === 'Error' ? e.message : 'Could not reach the office.'} Trying again.`; }
  if (line !== last) console.log(last = line);
  setTimeout(tick, asked ? 2000 : 4000);
}
mkdirSync(BOX, { recursive: true, mode: 0o700 });
const SELF = fileURLToPath(import.meta.url), HELPER = join(HOME, 'office.mjs'); // a fixed path agents can be told about
if (!existsSync(HELPER) || realpathSync(SELF) !== realpathSync(HELPER)) copyFileSync(SELF, HELPER);
tick();
