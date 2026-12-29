#!/usr/bin/env node
// Agent Office: a tiny read-only server for dist/office.html. Run `node build.mjs` first.
//
//   node server.mjs         start in the background
//   node server.mjs stop    stop it
//   node server.mjs run     run in this terminal (Ctrl-C to stop)
//
// It listens on 127.0.0.1 only, answers GET only, and takes nothing from the browser
// except which of two fixed pages it wants. It can list sessions and read history; there
// is no code here that messages, stops or changes one.

import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.OFFICE_PORT) || 4823;
const HOST = '127.0.0.1';
const PROJECT = /^[A-Za-z0-9][\w-]*$/.test(process.env.OFFICE_PROJECT ?? '') ? process.env.OFFICE_PROJECT : ''; // empty: every project
const APP_AO = '/Applications/Agent Orchestrator.app/Contents/Resources/daemon/ao';
const AO = process.env.OFFICE_AO || (existsSync(APP_AO) ? APP_AO : 'ao');
const SELF = fileURLToPath(import.meta.url);
const PAGE = fileURLToPath(new URL('../dist/office.html', import.meta.url));

const LIST_EVERY = 4_000;      // at most one session list per 4 s, and only while a page is open
const UPDATE_EVERY = 15_000;   // at most one history read per session per 15 s
const KEEP_LAST_GOOD = 20_000; // ride out a short hiccup before saying "unavailable"

// ---------- the only commands this server can run ----------

// run as if from a plain terminal: no session identity or tokens are passed on
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AO_')));

function ao(args) {
  return new Promise((resolve, reject) => {
    execFile(AO, args, { env: ENV, timeout: 10_000, maxBuffer: 8 << 20 }, (error, stdout) => {
      if (error) return reject(error);
      try { resolve(JSON.parse(stdout)); } catch (e) { reject(e); }
    });
  });
}
const listSessions = () => ao(['session', 'ls', ...(PROJECT ? ['--project', PROJECT] : []), '--json']);
const readHistory = (id) => ao(['session', 'history', id, '--limit', '2', '--json']);
const VALID_ID = /^[A-Za-z0-9][\w-]{0,63}-\d{1,6}$/;

// ---------- text cleaning: redact first, then tidy, then shorten ----------

const HIDDEN = '[hidden]';
export function clean(input, max) {
  let s = String(input ?? '').slice(0, 20_000);
  s = s
    .replace(/-----BEGIN[\s\S]*?(-----END[^-]*-----|$)/g, HIDDEN)
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*]|~~/g, '')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, 'a link')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, HIDDEN)
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]{6,}/gi, HIDDEN)
    .replace(/\b([\w-]*(?:password|passwd|passcode|pwd|secret|token|api[ _-]?key|access[ _-]?key|private[ _-]?key|credential|otp|pin)s?)["']?\s*[:=]\s*["']?[^\s"',;]+/gi, `$1 ${HIDDEN}`)
    .replace(/\b((?:password|passcode|secret|token|key|otp|pin|code)\s+(?:is|was)\s+)["']?(?=\S*[\d!@#$%^&])[^\s"',;]+/gi, `$1${HIDDEN}`)
    .replace(/\b(sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|glpat|npm|xox[a-z]|shp[a-z]{2}|whsec|AIza|AKIA|ASIA|eyJ)[-_]?[\w.-]{8,}/g, HIDDEN)
    .replace(/(?:~|\.{1,2})?(?:\/[\w.@+-]+){2,}\/?/g, 'a file')
    .replace(/[A-Za-z0-9_+/=-]{20,}/g, (w) => (/\d/.test(w) && /[A-Za-z]/.test(w)) || w.length >= 40 ? HIDDEN : w)
    .replace(/\+?\d[\d\s-]{8,}\d/g, HIDDEN)
    .replace(/^\s*#+\s*/gm, '')
    .replace(/^\s*(?:[-•]|\d+\.)\s+/gm, '')
    .replace(/^\s*\|.*$/gm, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return cut.slice(0, space > max * 0.6 ? space : cut.length).replace(/[\s,;:.(–-]+$/, '') + '…';
}

// ---------- session -> employee ----------

const HARNESS = { 'claude-code': 'Claude', codex: 'Codex' };
function stateOf(s) {
  const status = String(s.status ?? ''), activity = String(s.activity ?? '');
  if (s.isTerminated || /^(terminated|merged|done|completed|exited)$/.test(status) || activity === 'exited') return 'done';
  if (/input|blocked|waiting|stuck|turn_failed|attention/.test(`${status} ${activity}`)) return 'needs';
  if (activity === 'active' || status === 'working') return 'working';
  return 'idle';
}
const words = (status) => clean(String(status ?? '').replace(/_/g, ' ').replace(/^ci /, 'CI '), 30);

const updates = new Map(); // id -> { stamp, readAt, text }
async function latestUpdate(s) {
  const known = updates.get(s.id);
  if (known && (known.stamp === s.updatedAt || Date.now() - known.readAt < UPDATE_EVERY)) return known.text;
  let text = known?.text ?? '';
  try {
    const { turns = [] } = await readHistory(s.id);
    const said = turns.find((t) => t.agentResponse?.trim());
    if (said) text = clean(said.agentResponse, 170);
  } catch { /* keep the previous update */ }
  updates.set(s.id, { stamp: s.updatedAt, readAt: Date.now(), text });
  return text;
}

async function refresh() {
  const { data } = await listSessions();
  if (!Array.isArray(data)) throw new Error('unexpected session list');
  const sessions = data.filter((s) => VALID_ID.test(s.id));
  for (const id of updates.keys()) if (!sessions.some((s) => s.id === id)) updates.delete(id);
  const agents = [];
  for (const s of sessions) { // one at a time, to stay light on a busy Mac
    const number = Number(s.id.split('-').pop());
    const state = stateOf(s);
    agents.push({
      id: number,
      name: `${HARNESS[s.harness] ?? 'Agent'} ${number}`,
      task: clean(s.displayName || 'Untitled task', 110),
      state,
      asleep: state === 'idle' && Date.now() - Date.parse(s.lastActivityAt) > 90 * 60_000,
      status: words(s.status),
      update: state === 'done' ? '' : await latestUpdate(s),
    });
  }
  return agents.sort((a, b) => a.id - b.id);
}

let good = null, goodAt = 0, triedAt = 0, running = null;
async function snapshot() {
  if (!running && Date.now() - triedAt >= LIST_EVERY) {
    triedAt = Date.now();
    running = refresh()
      .then((agents) => { good = agents; goodAt = Date.now(); })
      .catch(() => {})
      .finally(() => { running = null; });
  }
  const fresh = () => good !== null && Date.now() - goodAt < KEEP_LAST_GOOD + LIST_EVERY;
  if (running && !fresh()) await running; // e.g. the first look after the page was closed for a while
  const live = fresh();
  return live ? { live: true, agents: good } : { live: false, agents: [] };
}

// ---------- http ----------

const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
function serve() {
  const hosts = new Set([`${HOST}:${PORT}`, `localhost:${PORT}`]);
  const server = http.createServer(async (req, res) => {
    const send = (code, type, body) => {
      res.writeHead(code, { ...HEADERS, 'Content-Type': `${type}; charset=utf-8` });
      res.end(body);
    };
    if (!hosts.has(req.headers.host)) return send(403, 'text/plain', 'Forbidden'); // blocks DNS rebinding
    if (req.method !== 'GET') return send(405, 'text/plain', 'Read only');
    const path = req.url.split('?')[0];
    try {
      if (path === '/') return send(200, 'text/html', readFileSync(PAGE));
      if (path === '/api/agents') return send(200, 'application/json', JSON.stringify(await snapshot()));
      if (path === '/api/about') return send(200, 'application/json', JSON.stringify({ app: 'agent-office', pid: process.pid }));
      send(404, 'text/plain', 'Not found');
    } catch { send(500, 'text/plain', 'Error'); }
  });
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use.` : e.message);
    process.exit(1);
  });
  server.listen(PORT, HOST, () => console.log(`Agent Office: http://${HOST}:${PORT}`));
}

async function about() {
  try {
    const r = await fetch(`http://${HOST}:${PORT}/api/about`, { signal: AbortSignal.timeout(1500) });
    const info = await r.json();
    return info.app === 'agent-office' ? info : null;
  } catch { return null; }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === (await import('node:fs')).realpathSync(process.argv[1])) {
  const command = process.argv[2] ?? 'start';
  if (command === 'run') serve();
  else if (command === 'stop') {
    const info = await about();
    if (info) process.kill(info.pid);
    console.log(info ? 'Agent Office stopped.' : 'Agent Office is not running.');
  } else if (command === 'start') {
    if (!(await about())) {
      spawn(process.execPath, [SELF, 'run'], { detached: true, stdio: 'ignore', cwd: '/', env: ENV }).unref();
      for (let i = 0; i < 25 && !(await about()); i++) await new Promise((r) => setTimeout(r, 200));
    }
    const up = await about();
    console.log(up ? `Agent Office is open at http://${HOST}:${PORT}` : `Could not start. Is something else using port ${PORT}?`);
    process.exitCode = up ? 0 : 1;
  } else console.log('Use: node server.mjs [start|stop|run]');
}
