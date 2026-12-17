// security.mjs: negative tests for /api/plan, /api/exec, /api/backup, /api/run. Starts the server in DRY-RUN; nothing is executed.
//   node tests/security.mjs [--url http://127.0.0.1:PORT/t/TOKEN/]   (a server you started yourself must use -DryRun)
import http from 'node:http';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let fails = 0, oks = 0, child = null;
const T = (name, cond, extra = '') => { if (cond) oks++; else { fails++; console.log('  FAIL ' + name + ' ' + extra); } };

function raw(base, method, p, body, { origin = true, host = true, ct = 'application/json', rawBody = null } = {}) {
  const u = new URL(base);
  return new Promise((res, rej) => {
    const data = rawBody !== null ? Buffer.from(rawBody) : (body === undefined ? null : Buffer.from(JSON.stringify(body)));
    const h = {};
    if (host !== false) h.Host = host === true ? `127.0.0.1:${u.port}` : host;
    if (data) { if (origin) h.Origin = origin === true ? `http://127.0.0.1:${u.port}` : origin; h['Content-Type'] = ct; h['Content-Length'] = data.length; }
    const r = http.request({ host: u.hostname, port: u.port, path: u.pathname.replace(/\/$/, '') + p, method, headers: h }, (rs) => {
      const ch = []; rs.on('data', (c) => ch.push(c)); rs.on('end', () => res({ status: rs.statusCode, body: Buffer.concat(ch).toString('utf8') }));
    });
    r.on('error', rej); r.setTimeout(60000, () => r.destroy(new Error('timeout')));
    if (data) r.write(data); r.end();
  });
}
async function start() {
  const port = 8800 + Math.floor(Math.random() * 90);
  child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'ps', 'server.ps1'), '-NoElevate', '-NoOpen', '-DryRun', '-Port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  return await new Promise((res, rej) => {
    let buf = ''; const t = setTimeout(() => rej(new Error('server did not start: ' + buf)), 30000);
    child.stdout.on('data', (d) => { buf += d; const m = /URL: (http:\/\/127\.0\.0\.1:\d+\/t\/[0-9a-f]+\/)/.exec(buf); if (m) { clearTimeout(t); res(m[1]); } });
    child.on('exit', () => rej(new Error('server exited: ' + buf)));
  });
}
const rejected = (r) => r.status >= 400 && r.status < 500;
const argI = process.argv.indexOf('--url');
try {
  const base = argI > 0 ? process.argv[argI + 1] : await start();
  const info = JSON.parse((await raw(base, 'GET', '/api/info')).body);
  if (!info.dry) { console.log('REFUSING: server is not in dry-run mode'); process.exitCode = 2; throw new Error('not dry'); }
  const col = await raw(base, 'POST', '/api/collect', { parts: ['winget', 'uninstall', 'security'] });
  const F = JSON.parse(col.body).facts;
  const k1 = F.uninstall.entries[0].handle;
  const P = (b, o) => raw(base, 'POST', '/api/plan', b, o);

  // --- unknown / forged refs ---
  for (const [name, b] of Object.entries({
    'unknown ref (winget)': { kind: 'winget_upgrade', ref: 'wu999', id: 'x' },
    'unknown ref (handle)': { kind: 'reg_remove', ref: 'k99999', id: 'x' },
    'unknown ref (set:)': { kind: 'open_settings', ref: 'set:nonexistent', id: 'x' },
    'unknown ref (tool:)': { kind: 'open_tool', ref: 'tool:cmd', id: 'x' },
    'unknown kind': { kind: 'run_anything', ref: 'wu0', id: 'x' },
    'ref of another kind (settings as tool)': { kind: 'open_tool', ref: 'set:defender', id: 'x' },
    'ref of another kind (handle as winget)': { kind: 'winget_upgrade', ref: k1, id: 'x' },
    'ref of another kind (winget as reg)': { kind: 'reg_remove', ref: 'wl0', id: 'x' },
    'path in ref': { kind: 'open_tool', ref: 'tool:..\\..\\evil', id: 'x' },
    'url as ref': { kind: 'open_url', ref: 'url:https://evil.example/', id: 'x' },
    'wgi: id never searched': { kind: 'winget_install', ref: 'wgi:Evil.Package', id: 'x' },
    'ins: id not in allowlist': { kind: 'winget_install', ref: 'ins:Evil.Package', id: 'x' },
    'option injection in wgi': { kind: 'winget_install', ref: 'wgi:--source evil', id: 'x' },
    'fw rule not from facts': { kind: 'fw_rules', ref: 'fw:Some-Other-Rule', id: 'x' },
    'ext not in facts': { kind: 'open_ext', ref: 'ext:Chrome:Default:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', id: 'x' },
    'profile traversal': { kind: 'profile_remove', ref: 'pdel:Chrome:..\\..\\Windows', id: 'x' },
    'ref is object': { kind: 'winget_upgrade', ref: { a: 1 }, id: 'x' },
    'ref is number': { kind: 'winget_upgrade', ref: 5, id: 'x' },
    'kind is number': { kind: 5, ref: 'wu0', id: 'x' },
    'missing kind': { ref: 'wu0', id: 'x' },
    'missing ref': { kind: 'winget_upgrade', id: 'x' },
    'bulk of non-upgrade kind': { kind: 'all', id: 'all', steps: [{ kind: 'reg_remove', ref: k1, id: 'a' }] },
    'bulk empty': { kind: 'all', id: 'all', steps: [] },
    'bulk too many': { kind: 'all', id: 'all', steps: Array.from({ length: 400 }, (_, i) => ({ kind: 'winget_upgrade', ref: 'wu' + i, id: 'a' + i })) },
    'overlong ref': { kind: 'winget_upgrade', ref: 'wu' + '9'.repeat(5000), id: 'x' },
    'overlong id': { kind: 'winget_upgrade', ref: 'wu0', id: 'x'.repeat(5000) },
    'control chars in ref': { kind: 'open_tool', ref: 'tool:hosts\u0000\r\n', id: 'x' },
    'quote in ref': { kind: 'open_ext', ref: 'ext:Chrome:Default:"&calc&"', id: 'x' },
    'array body': [1, 2], 'string body': 'x', 'null body': null,
  })) {
    const r = await P(b);
    T('plan rejected: ' + name, rejected(r), 'HTTP ' + r.status + ' ' + r.body.slice(0, 80));
    T('  no planId leaked: ' + name, !/planId/.test(r.body));
  }
  T('plan rejected: not JSON', rejected(await P(undefined, { rawBody: '{not json' })));
  T('plan rejected: overlong body', rejected(await P(undefined, { rawBody: JSON.stringify({ kind: 'x', pad: 'a'.repeat(40000) }) })));

  { // extra fields (argv, cmd, path ...) from the page are ignored: the plan is built from PowerShell's own facts only
    const r = await P({ kind: 'open_tool', ref: 'tool:hosts', id: 'x', argv: ['calc.exe'], argvs: [['calc.exe']], cmd: 'calc.exe', tool: 'x' });
    T('forged argv ignored (plan built from the allowlist)', r.status === 200 && !/calc/i.test(r.body) && /notepad/i.test(r.body), r.body.slice(0, 120));
  }
  // --- plan/exec/backup/run protocol ---
  const ok = await P({ kind: 'open_tool', ref: 'tool:hosts', id: 'tool:hosts' });
  T('sanity: a valid plan is accepted', ok.status === 200, ok.body.slice(0, 100));
  const pid = JSON.parse(ok.body).planId;
  const E = (b, o) => raw(base, 'POST', '/api/exec', b, o);
  T('exec rejected: missing planId', rejected(await E({})));
  T('exec rejected: planId not a string', rejected(await E({ planId: 5 })));
  T('exec rejected: unknown planId', rejected(await E({ planId: 'p' + '0'.repeat(32) })));
  T('exec rejected: overlong planId', rejected(await E({ planId: 'a'.repeat(3000) })));
  T('exec rejected: kind/ref in the exec call are not accepted', rejected(await E({ kind: 'open_tool', ref: 'tool:hosts' })));
  T('exec rejected: bad Origin', rejected(await E({ planId: pid }, { origin: 'http://evil.example' })));
  T('exec rejected: no Origin', rejected(await E({ planId: pid }, { origin: false })));
  T('exec rejected: wrong Content-Type', rejected(await E({ planId: pid }, { ct: 'text/plain' })));
  T('exec rejected: bad Host (DNS rebinding)', rejected(await E({ planId: pid }, { host: 'evil.example' })));
  T('plan rejected: bad Origin', rejected(await P({ kind: 'open_tool', ref: 'tool:hosts', id: 'x' }, { origin: 'http://evil.example' })));
  T('plan rejected: bad Host', rejected(await P({ kind: 'open_tool', ref: 'tool:hosts', id: 'x' }, { host: 'evil.example' })));
  T('plan rejected: wrong token path', rejected(await raw(base.replace(/t\/[0-9a-f]+/, 't/' + '0'.repeat(32)), 'POST', '/api/plan', { kind: 'open_tool', ref: 'tool:hosts', id: 'x' })));
  T('plan GET not allowed', rejected(await raw(base, 'GET', '/api/plan')));
  T('backup rejected: missing planId', rejected(await raw(base, 'POST', '/api/backup', {})));
  T('backup rejected: unknown planId', rejected(await raw(base, 'POST', '/api/backup', { planId: 'zzz' })));
  // a registry plan with backup:true that was never downloaded must refuse to run
  const reg = Object.values(F.uninstall.entries).find((e) => e.handle);
  const gh = await P({ kind: 'reg_remove', ref: reg.handle, id: 'x' });
  if (gh.status === 200 && JSON.parse(gh.body).backup) {
    const g2 = JSON.parse(gh.body).planId;
    const r = await E({ planId: g2, backup: true });
    T('exec rejected: backup:true but the backup was never served', r.status === 409, 'HTTP ' + r.status);
  } else console.log('  note: no registry plan available for the backup-not-served test (' + gh.status + ')');
  // first exec works, replay is refused
  const e1 = await E({ planId: pid });
  T('first exec of a valid plan works (dry-run)', e1.status === 200, e1.body.slice(0, 80));
  const e2 = await E({ planId: pid });
  T('exec rejected: replayed planId', e2.status === 404, 'HTTP ' + e2.status);
  T('run rejected: unknown run id', rejected(await raw(base, 'GET', '/api/run?id=nope')));
  T('run rejected: bad run id chars', rejected(await raw(base, 'GET', '/api/run?id=..%5C..%5Cx')));
  const q = await raw(base, 'GET', '/api/run');
  T('run rejected: no id', rejected(q));
} catch (e) { if (!/not dry/.test(e.message)) { console.log('ERROR', e.stack || e); fails++; } }
finally { if (child && child.pid) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } }
console.log(`${fails ? 'FAILED' : 'PASSED'}: ${oks} ok, ${fails} failed`);
process.exitCode = fails ? 1 : process.exitCode || 0;
