// same-moment.mjs: starts ps/server.ps1 (-NoElevate -NoOpen -DryRun), collects ALL parts live, loads the same ctx the page uses
// (web/app.js buildData: today, rules, eol, btsig, authroot, jvn), runs web/judge/build.js and writes the result JSON.
//   node tests/tools/same-moment.mjs --out result.json [--port 8861] [--cold]   (--cold: the server gets an empty TEMP, i.e. no cached public data; --no-jvn skips JVN) [--url http://127.0.0.1:P/t/TOKEN/] [--no-jvn] [--save-facts f.json]
// Then: node tests/tools/diff-items.mjs result.json --golden old-items.json
// Writes only where --out / --save-facts say (use a scratch folder: the files contain this PC's data).
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (n, d = null) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };
const out = arg('out'); if (!out) { console.error('--out required'); process.exit(2); }
const { build } = await import(pathToFileURL(path.join(ROOT, 'web', 'judge', 'build.js')).href);

function req(base, method, p, body) {
  const u = new URL(base);
  return new Promise((res, rej) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const r = http.request({ host: u.hostname, port: u.port, path: u.pathname.replace(/\/$/, '') + '/api' + p, method,
      headers: { Host: `127.0.0.1:${u.port}`, ...(data ? { Origin: `http://127.0.0.1:${u.port}`, 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, (rs) => {
      const ch = []; rs.on('data', (c) => ch.push(c)); rs.on('end', () => res({ status: rs.statusCode, body: Buffer.concat(ch).toString('utf8') }));
    });
    r.on('error', rej); r.setTimeout(900000, () => r.destroy(new Error('timeout')));
    if (data) r.write(data); r.end();
  });
}
const getj = async (base, p) => { const r = await req(base, 'GET', p); if (r.status !== 200) throw new Error(p + ' HTTP ' + r.status); return JSON.parse(r.body); };

let child = null;
async function start() {
  const port = Number(arg('port', 8861));
  const env = { ...process.env }; if (process.argv.includes('--cold')) { const d = arg('cold-dir') || fs.mkdtempSync(path.join(process.env.TEMP || '.', 'dc-cold-')); env.TEMP = d; env.TMP = d; console.log('cold cache dir', d); }
  child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'ps', 'server.ps1'), '-NoElevate', '-NoOpen', '-DryRun', '-Port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'], env });
  return await new Promise((res, rej) => {
    let buf = ''; const t = setTimeout(() => rej(new Error('server did not start: ' + buf)), 30000);
    child.stdout.on('data', (d) => { buf += d; const m = /URL: (http:\/\/127\.0\.0\.1:\d+\/t\/[0-9a-f]+\/)/.exec(buf); if (m) { clearTimeout(t); res(m[1]); } });
    child.on('exit', () => rej(new Error('server exited: ' + buf)));
  });
}
const stop = () => { if (child?.pid) try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };

try {
  const base = arg('url') || await start();
  const info = await getj(base, '/info');
  const T0 = Date.now(); const lap = (m) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}`);
  const coreP = Promise.all(['fixes', 'software', 'routers', 'jvn_alias'].map((n) => getj(base, `/rules/${n}.json`))
    .concat(['eol', 'authroot', 'btsig'].map((n) => getj(base, `/public/${n}.json`).catch(() => null)))).then((r) => { lap('core public data'); return r; });
  const colP = req(base, 'POST', '/collect', {}).then((r) => { lap('collect'); return r; });
  const [core, col] = await Promise.all([coreP, colP]);
  const c = JSON.parse(col.body);
  if (arg('save-facts')) fs.writeFileSync(arg('save-facts'), col.body);
  for (const [k, v] of Object.entries(c.errors || {})) console.log('collector error', k, v);
  const jvn = process.argv.includes('--no-jvn') ? null : await getj(base, '/public/jvn_index.json'); lap('jvn ' + (jvn ? jvn.entries.length : 'skipped'));
  const ctx = { today: info.today || new Date().toISOString().slice(0, 10), now: new Date().toISOString(), admin: !!info.admin,
    eol: core[4], rules: { fixes: core[0], software: core[1], routers: core[2], jvnAlias: core[3] }, authroot: core[5], btsig: core[6], jvn, wgsearch: null };
  const data = build(c.facts, ctx);
  fs.writeFileSync(out, JSON.stringify(data));
  console.log('items', data.items.length, 'written', out);
} catch (e) { console.error(String(e.stack || e)); process.exitCode = 1; } finally { stop(); }
