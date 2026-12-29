// An agent asks its office for things; the owner answers in one browser while a friend watches in another.
// node test/requests.mjs <page url> <api url>     Set X to a Chromium path to use your own browser.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const [page, api] = process.argv.slice(2), secret = () => randomBytes(18).toString('base64url'), room = secret(), errors = []; let bad = 0;
const ok = (what, yes, more = '') => { if (!yes) bad++; console.log(yes ? 'PASS' : 'FAIL', what, more); };
const home = mkdtempSync(join(tmpdir(), 'office-')), connector = new URL('../office/public/office-connect.mjs', import.meta.url).pathname; mkdirSync('test/out', { recursive: true });
mkdirSync(join(home, '.claude/projects/-shop'), { recursive: true }); const touch = () => ['aaa', 'bbb', 'ccc'].forEach((id) => writeFileSync(join(home, `.claude/projects/-shop/${id}.jsonl`), JSON.stringify({ cwd: '/work/shop' }) + '\n')); touch();
const env = (session) => ({ PATH: process.env.PATH, HOME: home, OFFICE_AO: '/nonexistent', ...(session && { CLAUDE_CODE_SESSION_ID: session }) });
const run = (args, session) => { const c = spawn(process.execPath, args, { env: env(session) }); c.text = ''; for (const s of [c.stdout, c.stderr]) s.on('data', (d) => { c.text += d; }); c.done = new Promise((r) => c.on('exit', (code) => r({ code, text: c.text.trim() }))); return c; };
const ask = (session, ...args) => run([join(home, '.agent-office/office.mjs'), 'ask', ...args], session).done;
let browser, link;
try {
  const early = await run([connector, 'ask', 'approval', 'Hello?'], 'aaa').done; ok('asking with no office connected fails clearly', early.code === 2, early.text);
  browser = await chromium.launch({ executablePath: process.env.X, args: process.platform === 'darwin' ? ['--use-angle=metal', '--enable-gpu'] : [] });
  const open = async (name, size, night) => { const c = await browser.newContext({ viewport: size, ...(size.width < 600 && { hasTouch: true, deviceScaleFactor: 2 }) }), p = await c.newPage(); p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => m.type() === 'error' && !/409/.test(m.text()) && errors.push(m.text())); await c.addInitScript((m) => localStorage.setItem('office-light', m), night ? 'night' : 'day'); await p.goto(`${page}#${room}`); await p.fill('#name', name); await p.keyboard.press('Enter'); await p.waitForTimeout(700); return p; };
  const maya = await open('Maya', { width: 1280, height: 800 }), key = await maya.evaluate(() => localStorage.getItem('office-key'));
  const peter = await open('Peter', { width: 390, height: 844 }, true);
  link = run([connector, api, room, key, '--tasks']); await maya.waitForTimeout(5500);
  const deploy = ask('aaa', 'approval', 'Deploy the new checkout to production? token=abc123secret', '--wait', '60'), review = ask('bbb', 'review', 'Review the refund tests', '--wait', '50'), question = ask('ccc', 'question', 'Blue or green for the button?', '--wait', '60');
  await maya.waitForTimeout(9500); await maya.screenshot({ path: 'test/out/ask-1.png' });
  ok('the owner sees three requests', (await maya.locator('#waiting').textContent()) === '3 requests for you', await maya.locator('#waiting').textContent()); ok('the tab title counts them', (await maya.title()).startsWith('(3)'));
  const id = async (words) => maya.locator('.tag[data-ask]', { hasText: words }).getAttribute('data-id'), select = async (p, tag) => { await p.evaluate((t) => document.querySelector(`.tag[data-id="${t}"]`).click(), tag); await p.waitForTimeout(1300); };
  const A = await id('approval'), R = await id('review'), Q = await id('question');
  await select(peter, A); const seen = await peter.locator('#panel').innerText(); await peter.screenshot({ path: 'test/out/ask-2-friend.png' });
  ok('a friend cannot read a private request', !/Deploy/.test(seen) && /Only Maya/.test(seen), seen.replace(/\n+/g, ' | ')); ok('and cannot react to it', !(await peter.locator('#yes').isVisible()));
  await select(maya, A); const mine = await maya.locator('#panel').innerText(); await maya.screenshot({ path: 'test/out/ask-3-owner.png' }); ok('the owner reads it, with secrets removed', /Deploy the new checkout/.test(mine) && !/abc123/.test(mine));
  await maya.fill('#note', 'Go, but after 6pm'); await maya.locator('#yes').click(); await maya.waitForTimeout(500); await maya.screenshot({ path: 'test/out/ask-4-approved.png' });
  const a = await deploy; ok('the agent hears APPROVED with the note', a.code === 0 && /^APPROVED/.test(a.text) && /after 6pm/.test(a.text), a.text.replace(/\n/g, ' / '));
  await maya.waitForTimeout(2300); await select(maya, R); await maya.locator('#no').click(); const v = await review; ok('the agent hears DECLINED', v.code === 1 && /^DECLINED/.test(v.text), v.text);
  await maya.waitForTimeout(2600); await select(maya, Q); await maya.fill('#note', 'Green'); await maya.locator('#yes').click(); const q = await question; ok('the agent gets an answer to a question', q.code === 0 && /Green/.test(q.text), q.text.replace(/\n/g, ' / '));
  link.kill(); link = run([connector, api, room, key, '--tasks', '--share-requests']); await maya.keyboard.press('Escape'); await maya.waitForTimeout(1500);
  const open2 = ask('bbb', 'review', 'Is the new logo okay?', '--wait', '14'); await maya.waitForTimeout(6500); await peter.keyboard.press('Escape'); await select(peter, R); ok('a friend can read a shared request', /new logo/.test(await peter.locator('#panel').innerText())); await peter.locator('#yes').click(); await maya.waitForTimeout(1500); await select(maya, R); ok('the friend’s reaction shows', /👍 Peter/.test(await maya.locator('#panel').innerText()));
  const half = await open2; ok('a friend’s thumbs up is not an approval', half.code === 3 && /1 said it looks good/.test(half.text), half.text.split('\n')[0]); await run([connector, 'cancel', /answer (\w+)/.exec(half.text)[1]]).done;
  const slow = await ask('aaa', 'approval', 'One more thing', '--wait', '1'); ok('no answer is never an approval', slow.code === 3 && /not an approval/.test(slow.text)); const left = /answer (\w+)/.exec(slow.text)[1];
  const gone = await run([connector, 'cancel', left]).done; ok('a request can be withdrawn', gone.code === 0);
  await maya.keyboard.press('Escape'); await maya.waitForTimeout(700); await maya.locator('[data-emote=dance]').click(); await maya.waitForTimeout(1200); await maya.screenshot({ path: 'test/out/ask-5.png' }); await maya.waitForTimeout(2200); ok('nothing is left waiting', !(await maya.locator('#waiting').isVisible()));
  await peter.keyboard.press('Escape'); await peter.waitForTimeout(1500); await peter.screenshot({ path: 'test/out/ask-6-phone-night.png' });
  await maya.locator('#light').click(); await maya.waitForTimeout(3000); await maya.screenshot({ path: 'test/out/ask-7-night.png' });
  ok('no errors', !errors.length, errors.slice(0, 3).join(' | '));
} catch (e) { bad++; console.log('STOP', e.message.slice(0, 500), errors.slice(0, 3), link?.text); }
finally { link?.kill(); await browser?.close(); rmSync(home, { recursive: true, force: true }); console.log(bad ? `${bad} failed` : 'all passed'); process.exit(bad ? 1 : 0); }
