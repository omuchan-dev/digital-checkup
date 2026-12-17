// jvn.js: 旧 Python 版 の照合（索引はもう取れている前提。PC に何が入っているかは通信に出ない）。
// version_hit（単純な「以前」「未満」だけ比べる）と Matcher.match。LLM は使わない。
import { normName, normVendor, cmpStr } from './common.js';
import { pyRe, pyStrip } from './winget.js';

// Python の int() / \d は Unicode の十進数字も読む。桁が大きくても落ちないよう BigInt で持つ
const ND = /^\p{Nd}$/u;
function digitVal(ch) {
  const cp = ch.codePointAt(0);
  if (cp < 128) return cp - 48;
  let s = cp;
  while (ND.test(String.fromCodePoint(s - 1))) s--;
  return (cp - s) % 10;
}
function toBig(str) { let v = 0n; for (const ch of str) v = v * 10n + BigInt(digitVal(ch)); return v; }

/** Python の vtuple（数字の並び。BigInt の配列） */
export function vtupleBig(v) {
  return (String(v || '').match(/\p{Nd}+/gu) || []).map(toBig);
}
export function cmpBigTuple(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

const LE = pyRe('^(?:バージョン|ver\\.?|version)?\\s*v?([\\d][\\d.]*)\\s*(?:およびそれ以前|以前|and earlier|or earlier)$', 'i');
const LT = pyRe('^(?:バージョン|ver\\.?|version)?\\s*v?([\\d][\\d.]*)\\s*(?:より前|未満|before)$', 'i');

/** true=該当 / false=該当しない / null=機械的に比べられない。単純な「以前」「未満」だけ比べる。 */
export function versionHit(installed, vers) {
  const inst = vtupleBig(installed);
  if (!inst.length || !vers || !vers.length) return null;
  const res = [];
  for (let s of vers) {
    s = pyStrip(s);
    let m = LE.exec(s);
    if (m) { res.push(cmpBigTuple(inst, vtupleBig(m[1])) <= 0); continue; }
    m = LT.exec(s);
    if (m) { res.push(cmpBigTuple(inst, vtupleBig(m[1])) < 0); continue; }
    return null;
  }
  return res.some(Boolean);
}

export class Matcher {
  constructor(idx, alias) {
    this.byProd = new Map();
    for (const e of (idx || {}).entries || []) {
      for (const a of e.aff) {
        const pn = normName(a.p);
        if ([...pn].length < 4) continue;
        let l = this.byProd.get(pn);
        if (!l) this.byProd.set(pn, l = []);
        l.push([e, a]);
      }
    }
    this.prods = [...this.byProd.keys()];
    const al = alias || {};
    this.alProd = new Map(Object.entries(al.products || {}).map(([k, v]) => [normName(k), v.map(normName)]));
    this.alVend = new Map(Object.entries(al.vendors || {}).map(([k, v]) => [normVendor(k), v.map(normVendor)]));
  }

  _vendorOk(publisher, jv) {
    const pv = normVendor(publisher), jvn = normVendor(jv);
    if ([...pv].length < 3 || [...jvn].length < 3) return false;
    if (jvn.includes(pv) || pv.includes(jvn)) return true;
    for (const [k, targets] of this.alVend) {
      if (k && pv.includes(k) && targets.some((t) => t && jvn.includes(t))) return true;
    }
    return false;
  }

  /** -> null か {count, ids(最大5), status('warn'|'bad'), definite(最大3), aff} */
  match(name, publisher = '', version = '', opt = {}) {
    const extra = (opt && opt.extraNames) || [];
    const sn = normName(name);
    const cand = [sn, ...extra.filter((x) => x).map(normName)];
    if ([...sn].length < 4 && !cand.some((c) => [...c].length >= 4)) return null;
    const targets = new Set();
    for (const c of cand) {
      if ([...c].length < 4) continue;
      for (const p of this.prods) {
        if (p === c) targets.add(p);
        else if (c.includes(p) && (c.startsWith(p) || c.endsWith(p)) && p.length * 2 >= c.length) targets.add(p);
      }
      for (const [k, vs] of this.alProd) {
        if (k && c.includes(k)) for (const v of vs) if (this.byProd.has(v)) targets.add(v);
      }
    }
    const seen = new Map();
    for (const p of targets) {
      for (const [e, a] of this.byProd.get(p)) {
        const vok = this._vendorOk(publisher, a.v);
        if (!vok && !(p === sn && [...p].length >= 8)) continue;
        const vh = vok ? versionHit(version, a.ver) : null;
        if (vh === false) continue;
        const prev = seen.get(e.id);
        if (prev === undefined || (vh === true && !prev[1])) {
          seen.set(e.id, [e.d, vh === true, Array.from((a.ver || []).filter((x) => x).map(String).join('、')).slice(0, 80).join('')]);
        }
      }
    }
    if (!seen.size) return null;
    const ids = [...seen.keys()].sort((x, y) => cmpStr(seen.get(y)[0], seen.get(x)[0]) || cmpStr(y, x));
    const definite = ids.filter((i) => seen.get(i)[1]);
    const aff = {};
    for (const i of ids.slice(0, 5)) aff[i] = seen.get(i)[2];
    return { count: ids.length, ids: ids.slice(0, 5), status: definite.length ? 'bad' : 'warn', definite: definite.slice(0, 3), aff };
  }
}

const CACHE = new WeakMap();
/** -> [Matcher, ok]。ctx.jvn は索引（{entries:[…]}）か null。索引が無くても Matcher は返す（何にも一致しない）。 */
export function getMatcher(ctx) {
  let r = CACHE.get(ctx);
  if (!r) {
    const alias = ctx && ctx.rules && ctx.rules.jvnAlias;
    r = [new Matcher((ctx && ctx.jvn) || null, alias), !!(ctx && ctx.jvn)];
    CACHE.set(ctx, r);
  }
  return r;
}
