// Fails if any .ps1 (and start.cmd) breaks the PowerShell 5.1 encoding rules:
//  - non-ASCII content requires a UTF-8 BOM
//  - every .ps1 / .cmd must use CRLF line endings (no bare LF)
// Usage: node tests/tools/check-ps-encoding.mjs
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const skip = new Set(['.git', 'node_modules']);
const files = [];
(function walk(d) {
  for (const n of readdirSync(d)) {
    if (skip.has(n)) continue;
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(ps1|cmd)$/i.test(n)) files.push(p);
  }
})(root);

let bad = 0;
for (const f of files) {
  const b = readFileSync(f);
  const rel = f.slice(root.length + 1);
  const hasBom = b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf;
  const body = hasBom ? b.subarray(3) : b;
  const nonAscii = body.some((x) => x > 0x7f);
  const errs = [];
  if (nonAscii && !hasBom) errs.push('non-ASCII but no UTF-8 BOM');
  let lf = 0;
  for (let i = 0; i < body.length; i++) if (body[i] === 0x0a && (i === 0 || body[i - 1] !== 0x0d)) lf++;
  if (lf) errs.push(`${lf} line(s) with LF only (need CRLF)`);
  if (/\.cmd$/i.test(f) && nonAscii) errs.push('.cmd must be ASCII');
  if (errs.length) { bad++; console.log(`NG  ${rel}: ${errs.join('; ')}`); }
  else console.log(`ok  ${rel}${nonAscii ? ' (BOM+UTF-8)' : ' (ASCII)'}`);
}
if (bad) { console.log(`\n${bad} file(s) failed`); process.exit(1); }
console.log(`\nall ${files.length} files ok`);
