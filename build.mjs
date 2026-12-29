// Builds everything into dist/ and office/public/. No dependencies.
//
//   node build.mjs                                   page and API on the same address
//   OFFICE_API=https://api.example.com node build.mjs   also writes dist/site for a separate page host
import { gzipSync } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const here = (p) => new URL(p, import.meta.url), read = (p) => readFileSync(here(p), 'utf8'), write = (p, x) => writeFileSync(here(p), x);

// three.js goes inside the page: turn its final `export {…}` into one THREE object
let three = read('client/three.module.min.js'); const at = three.lastIndexOf('export{');
const names = three.slice(at + 7, three.indexOf('}', at)).split(',').map((p) => { const [a, b] = p.split(' as '); return `${(b || a).trim()}:${a.trim()}`; });
three = `${three.slice(0, at)}const THREE={${names.join(',')}};`;
const page = read('client/office.html').replace('/*THREE*/', () => three), web = page.replace('const WEB = false;', 'const WEB = true;');

// the connector is one file, so it carries its own copy of the redaction code
const clean = read('local/server.mjs').match(/const HIDDEN[\s\S]*?\n}\n/)[0].replace('export ', '');
const connector = read('client/connect.mjs').replace('/*CLEAN*/', () => clean);

for (const d of ['dist/', 'office/public/']) mkdirSync(here(d), { recursive: true });
write('dist/office.html', page);
write('office/public/index.html.gz', gzipSync(web, { level: 9 }));
write('office/public/office-connect.mjs', connector);

if (process.env.OFFICE_API) {
  const api = new URL(process.env.OFFICE_API).origin; mkdirSync(here('dist/site/'), { recursive: true });
  write('dist/site/index.html', web.replace("const API = '';", () => `const API = '${api}';`));
  write('dist/site/office-connect.mjs', connector);
  write('dist/site/vercel.json', JSON.stringify({ headers: [{ source: '/(.*)', headers: [
    { key: 'Content-Security-Policy', value: `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src ${api}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` },
    { key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Referrer-Policy', value: 'no-referrer' }] }] }, null, 2));
}
