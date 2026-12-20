// security.js: 旧 Python 版の build_items の移植。sec = report.security（集め終わった事実）。純関数（DOM・fetch・Node API・new Date() に触らない）。
// 日本語の文は Python とバイト一致。Python との違いに注意した所には「PY:」と書く。
import { G1, G2, G3, G4, SETTINGS, TOOLS, OPEN_FOR, RISK, NEED, FW_NAME, PORT_HELP, FAMOUS, SECURITY_DOM } from './sec-tables.js';

// ---- Python の挙動の小物 ----
const isDict = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
// PY: 真偽（空の list/dict/文字列・0・None は偽。JS の [] や {} は真なので別に判定する）
const T = (x) => {
  if (x === null || x === undefined || x === false || x === 0 || x === '') return false;
  if (Array.isArray(x)) return x.length > 0;
  if (isDict(x)) return Object.keys(x).length > 0;
  return true;
};
// PY: str(x)（f 文字列の {x} も同じ）。None → 'None'、True → 'True'
const S = (x) => (x === null || x === undefined ? 'None' : x === true ? 'True' : x === false ? 'False' : String(x));
// PY: dict.get(k)（無いときも None）
const nn = (x) => (x === undefined ? null : x);
// PY: L()：None・{} は空、配列でなければ1要素の配列
const L = (x) => (x === null || x === undefined || (isDict(x) && Object.keys(x).length === 0) ? [] : Array.isArray(x) ? x : [x]);
const has = (o, k) => isDict(o) && Object.prototype.hasOwnProperty.call(o, k);
// PY: int(x)（失敗したら例外 → guard が拾う）
const pyInt = (x) => {
  if (typeof x === 'number' && Number.isInteger(x)) return x;
  if (typeof x === 'boolean') return x ? 1 : 0;
  if (typeof x === 'string' && /^\s*[+-]?\d+\s*$/.test(x)) return parseInt(x, 10);
  throw new TypeError('invalid literal for int()');
};
// PY: 文字列の比較（コードポイント順）
const cpCmp = (a, b) => {
  const x = Array.from(a), y = Array.from(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) { const d = x[i].codePointAt(0) - y[i].codePointAt(0); if (d) return d; }
  return x.length - y.length;
};
const cpSlice = (s, n) => Array.from(s).slice(0, n).join('');
const pyLower = (s) => String(s).toLowerCase();
const pyUpper = (s) => String(s).toUpperCase();
const stripChars = (s, chars) => { let a = 0, b = s.length; while (a < b && chars.includes(s[a])) a++; while (b > a && chars.includes(s[b - 1])) b--; return s.slice(a, b); };

const dayNum = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / 86400000);
// PY: datetime.date.fromisoformat（YYYY-MM-DD と YYYYMMDD）→ 日数。だめなら null
function parseDate(s) {
  if (typeof s !== 'string') return null;
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(s);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dayNum(y, mo, d);
}
// PY: datetime.fromisoformat(str.replace('Z','+00:00')) → {ms(UTC), date:'YYYY-MM-DD'（書かれた側の日付）}。naive は UTC 扱い。だめなら null
function parseDateTime(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2})(?::(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?)?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(String(v).replace('Z', '+00:00'));
  if (!m) return null;
  const [, y, mo, d, h = '0', mi = '0', se = '0', fr = '0', tz = '+00:00'] = m;
  const t = /^([+-])(\d{2}):?(\d{2})?$/.exec(tz);
  const off = (t[1] === '-' ? -1 : 1) * (+t[2] * 60 + +(t[3] || 0));
  const ms = Date.UTC(+y, +mo - 1, +d, +h, +mi, +se, Math.floor(+('0.' + fr) * 1000)) - off * 60000;
  return { ms, date: `${y}-${mo}-${d}` };
}

export function buildSecurity(sec, item, book, ctx) {
  if (!T(sec) || !sec.ok) return [];
  const TODAY = parseDate((ctx && ctx.today) || '');
  const nowP = ctx && ctx.now ? parseDateTime(ctx.now) : null;
  const NOW = nowP ? nowP.ms : (TODAY === null ? 0 : TODAY * 86400000);
  const admin = T(sec.admin);
  const errs = sec.errors || {};
  const rows = [];

  const _age = (s) => { const d = parseDate(s); return d === null || TODAY === null ? null : TODAY - d; };
  const _ago = (d) => (d === 0 ? '今日' : `${d}日前`);
  const mget = (o, k) => nn(isDict(o) ? o[k] : undefined);

  function add(id_, group, name, value, status, note, o = {}) {
    const { howto = '', fix = [], icon = null, children = null, lst = false, badge = null, help = null } = o;
    const it = item('sec-' + id_, group, name, value, status, note, null, howto);
    it.sec = true;
    if (icon) it.icon = icon;
    if (lst) it.lst = true;
    if (T(children)) it.children = children;
    if (badge) it.badge = badge;
    const keys = [...fix, ...(OPEN_FOR[id_] || []).filter((k) => !fix.includes(k))];
    let fx = keys.map((k) => (typeof k !== 'string' ? k : k.startsWith('tool:') ? book.tool(k.slice(5), ...TOOLS[k.slice(5)]) : book.settings(k, ...SETTINGS[k])));
    fx = fx.filter((f) => T(f));
    for (const f of fx) if (help && has(help, f.id)) f.help = help[f.id];
    if (fx.length) it.fixes = fx;
    rows.push(it);
    return it;
  }
  function guard(fn) {
    try { fn(); } catch (e) {
      add('err-' + fn.name, G1, fn.name.replaceAll('_', ' '), '', 'unknown', `判定に失敗しました（${e && e.constructor ? e.constructor.name : 'Error'}）。他の項目は続けています。`);
    }
  }
  const ADMIN_HINT = '管理者で起動すると調べられます。';
  const NOADM = admin ? '' : ADMIN_HINT;

  // ------------------------------------------------ 🛡️ Windows の守り
  function ウイルス対策() {
    const av = sec.av;
    if (!T(av)) return add('av', G1, 'ウイルス対策', '', 'unknown', '調べられませんでした。' + NOADM);
    const d = av.defender, prods = L(av.products);
    const others = prods.filter((p) => T(p.name) && !pyLower(p.name).includes('defender') && T(p.on));
    // Defender の問い合わせが失敗・時間切れのときは「オフ」と決めつけない（Windows セキュリティの情報で分かる分だけ言う）
    if (!T(d) && T(av.defenderErr) && !others.length) {
      const def = prods.find((p) => T(p.name) && pyLower(p.name).includes('defender'));
      if (def && T(def.on)) return add('av', G1, 'ウイルス対策', 'Microsoft Defender', 'ok', 'リアルタイム保護はオン（Windows セキュリティの情報。定義ファイルの日付は取れませんでした）。');
      if (!def) return add('av', G1, 'ウイルス対策', '', 'unknown', '調べられませんでした。' + NOADM);
      // Windows セキュリティが Defender をオフと言っている：問い合わせの失敗はサービス停止のことが多いので、下の「オフ」に進む
    }
    let nm, ok;
    if (T(d) && T(d.realtime)) { nm = 'Microsoft Defender'; ok = true; }
    else if (others.length) { nm = others[0].name; ok = true; }
    else { nm = T(d) ? 'Microsoft Defender' : (prods.length ? prods[0].name : ''); ok = false; }
    if (!ok) {
      return add('av', G1, 'ウイルス対策', T(nm) ? nm : 'なし', 'bad', 'リアルタイム保護がオフです。ウイルスやマルウェアを検知できない状態です。\nWindows セキュリティでリアルタイム保護をオンにしてください。', { fix: ['defender'] });
    }
    const bits = [];
    let st = 'ok';
    if (T(d) && nm === 'Microsoft Defender') {
      const age = _age(nn(d.sigUpdated));
      if (age !== null) {
        bits.push(`定義ファイルは${_ago(age)}の更新`);
        if (age > 7) st = 'warn';
      }
      const q = nn(d.quickScan);
      bits.push(T(q) ? `最後のクイックスキャン ${S(q)}` : 'クイックスキャンの記録なし');
    } else {
      const up = nn(others[0].upToDate);
      bits.push('他社製の対策アプリが有効' + (T(up) ? '' : '（定義が古い可能性）'));
      if (up === false) st = 'warn';
    }
    let note = 'リアルタイム保護はオン。' + bits.join('、') + '。';
    if (st === 'warn') note += '\n定義が7日以上古くなっています。Windows Update か Windows セキュリティで更新してください。';
    return add('av', G1, 'ウイルス対策', nm, st, note, { fix: st === 'warn' ? ['defender', 'windowsupdate'] : [] });
  }
  guard(ウイルス対策);

  function ファイアウォール() {
    const fw = sec.fw;
    if (!T(fw)) return add('fw', G1, 'ファイアウォール', '', 'unknown', '調べられませんでした。' + NOADM);
    const jp = { Domain: 'ドメイン', Private: 'プライベート', Public: 'パブリック' };
    const off = fw.filter((p) => !T(p.on)).map((p) => (has(jp, p.name) ? jp[p.name] : p.name));
    if (off.length) {
      return add('fw', G1, 'ファイアウォール', off.join('、') + ' がオフ', 'bad',
        'ファイアウォールが ' + off.join('、') + ' でオフです。外からの接続を止められない状態です。\nWindows セキュリティでオンにしてください。', { fix: ['firewall'] });
    }
    return add('fw', G1, 'ファイアウォール', '3つとも オン', 'ok', 'ドメイン・プライベート・パブリックのすべてでオンです。');
  }
  guard(ファイアウォール);

  function windows_update() {
    const hf = T(sec.hotfix) ? sec.hotfix : {}, pz = T(sec.wupause) ? sec.wupause : {};
    let paused = null;
    for (const k of ['qualityEnd', 'featureEnd', 'allEnd']) {
      const v = nn(pz[k]);
      if (T(v)) {
        const dt = parseDateTime(v);
        if (dt && dt.ms > NOW) paused = paused === null ? dt.date : (cpCmp(paused, dt.date) <= 0 ? paused : dt.date);
      }
    }
    const last = nn(hf.last);
    const age = _age(last);
    if (age === null && paused === null) return add('wu', G1, 'Windows Update', '', 'unknown', '更新の履歴を読めませんでした。');
    let st = 'ok';
    const bits = [], how = [];
    if (age !== null) {
      bits.push(`最後に更新が入ったのは${_ago(age)}（${S(last)}）`);
      if (age >= 45) { st = 'warn'; how.push(`${age}日更新が入っていません。Windows Update で更新を確認してください。`); }
    }
    if (paused !== null) {
      st = 'warn';
      bits.push(`更新は ${paused} まで一時停止中`);
      how.push('更新が一時停止されています。必要がなければ再開してください。');
    }
    return add('wu', G1, 'Windows Update', age !== null ? `${age}日前` : '一時停止中', st, bits.join('。') + '。' + (how.length ? '\n' + how.join('') : ''), { fix: ['windowsupdate'] });
  }
  guard(windows_update);

  function bitlocker() {
    const b = T(sec.bitlocker) ? sec.bitlocker : {}, lp = T(sec.laptop) ? sec.laptop : {};
    const chassis = new Set(L(lp.chassis));
    const is_nb = T(lp.battery) || [8, 9, 10, 11, 12, 14, 18, 21, 30, 31, 32].some((c) => chassis.has(c));
    const stt = T(b.status) ? S(b.status) : '';
    const home = pyLower(T(b.edition) ? S(b.edition) : '').startsWith('core');
    const pro_ok = home && T(b.tpmReady) && S(T(b.tpmVer) ? b.tpmVer : '').startsWith('2') && T(b.uefi);
    const nm = home ? 'ディスクの暗号化' : 'ディスクの暗号化（BitLocker）';
    if (!stt || T(b.err)) {
      return add('bitlocker', G1, nm, '', 'unknown', ('調べられませんでした。' + NOADM) + '\n設定の「デバイスの暗号化」で状態を確認できます。', { fix: ['deviceencryption'] });
    }
    if (['fullyencrypted', 'encryptioninprogress'].includes(pyLower(stt)) || ['On', '1'].includes(S(nn(b.protection)))) {
      return add('bitlocker', G1, nm, '暗号化されている', 'ok', `システムドライブ（${S(nn(b.drive))}）は暗号化されています。`);
    }
    const why = is_nb ? 'ノート PC なので、紛失や盗難でディスクの中身を読まれる恐れがあります。' : 'PC を持ち出さないなら影響は小さいですが、盗難にあうと中身を読まれます。';
    let how, fx;
    if (!home) { how = '設定の「デバイスの暗号化」か BitLocker をオンにしてください。'; fx = ['deviceencryption']; }
    else if (pro_ok) {
      how = '設定に「デバイスの暗号化」があればオンにしてください。無いときも、この PC は TPM 2.0 を積んでいるので、' +
        'Windows 11 Pro にすると BitLocker で暗号化できます。';
      fx = ['deviceencryption', 'activation'];
    } else { how = '設定に「デバイスの暗号化」があればオンにしてください。無いときは、この PC では Windows の暗号化を使えません。'; fx = ['deviceencryption']; }
    return add('bitlocker', G1, nm, '暗号化なし', is_nb ? 'bad' : 'warn',
      `システムドライブ（${S(nn(b.drive))}）が暗号化されていません。${why}\n${how}`, { fix: fx });
  }
  guard(bitlocker);

  function uac() {
    const u = mget(sec.reg, 'uac') || {};
    const lua = nn(u.lua), cp = nn(u.consent);
    if (lua === 0) return add('uac', G1, 'ユーザーアカウント制御（UAC）', 'オフ', 'bad', 'UAC がオフです。管理者権限が確認なしで使われます。\nコントロールパネルの「ユーザー アカウント制御設定の変更」でオンにしてください。');
    if (cp === 0) return add('uac', G1, 'ユーザーアカウント制御（UAC）', '確認なし', 'warn', '管理者の操作が確認なしで通る設定です。\nコントロールパネルの「ユーザー アカウント制御設定の変更」で、通知を出す設定にしてください。');
    return add('uac', G1, 'ユーザーアカウント制御（UAC）', 'オン', lua !== null ? 'ok' : 'unknown', lua !== null ? 'UAC はオンです。' : '設定を読めませんでした。');
  }
  guard(uac);

  function secureboot() {
    const v = mget(sec.reg, 'secureBootReg');
    if (v === 1) return add('secureboot', G1, 'セキュアブート', 'オン', 'ok', '起動時に改ざんされたシステムを読み込まない設定が有効です。');
    if (v === 0) return add('secureboot', G1, 'セキュアブート', 'オフ', 'warn', 'セキュアブートがオフです。起動時に紛れ込む不正なプログラムを防げません。\nUEFI 設定（BIOS）でオンにできます。', { fix: ['devicesecurity'] });
    return add('secureboot', G1, 'セキュアブート', '対応していない', 'unknown', 'UEFI のセキュアブートの状態が見つかりません（旧式の BIOS 起動か、対応していない PC です）。', { fix: ['devicesecurity'] });
  }
  guard(secureboot);

  function hvci() {
    const dg = T(sec.dg) ? sec.dg : {}, reg = mget(sec.reg, 'hvciReg');
    const running = T(dg) ? L(dg.running).map(pyInt).includes(2) : null;
    const on = running !== null ? running : (reg !== null ? reg === 1 : null);
    if (on) return add('hvci', G1, 'メモリ整合性（コア分離）', 'オン', 'ok', '不正なドライバーがカーネルのメモリを書き換えるのを防ぐ機能が有効です。');
    if (on === null) return add('hvci', G1, 'メモリ整合性（コア分離）', '', 'unknown', '状態を読めませんでした。', { fix: ['coreisolation'] });
    return add('hvci', G1, 'メモリ整合性（コア分離）', 'オフ', 'warn', 'メモリ整合性がオフです。不正なドライバーへの備えが弱い状態です。\nWindows セキュリティのコア分離でオンにしてください（古いドライバーがあるとオンにできない場合があります）。', { fix: ['coreisolation'] });
  }
  guard(hvci);

  function smartapp() {
    const v = mget(sec.reg, 'sac');
    if (v === null) return;
    if (v === 1 || v === 2) return add('sac', G1, 'スマート アプリ コントロール', v === 1 ? 'オン' : '評価中', 'ok', '信頼できないアプリの実行を止める機能が' + (v === 1 ? '有効です。' : '評価モードで動いています。'));
    return add('sac', G1, 'スマート アプリ コントロール', 'オフ', 'unknown', 'オフです。Windows 11 の新規インストール時にしかオンにできない機能なので、必須ではありません。', { fix: ['appbrowser'] });
  }
  guard(smartapp);

  // ------------------------------------------------ 🚪 外部からの接続
  function rdp() {
    const r = mget(sec.reg, 'rdp') || {};
    if (nn(r.deny) === null) return add('rdp', G2, 'リモート デスクトップ', '', 'unknown', '設定を読めませんでした。', { fix: ['remotedesktop'] });
    if (r.deny === 1) return add('rdp', G2, 'リモート デスクトップ', '無効', 'ok', '外からの画面接続は受け付けていません。');
    if (nn(r.nla) === 0) return add('rdp', G2, 'リモート デスクトップ', '有効（認証が弱い）', 'bad', 'リモート デスクトップが有効で、ネットワーク レベル認証（NLA）が無効です。ログイン前の画面が外にさらされます。\n使っていなければ無効に、使うなら NLA をオンにしてください。', { fix: ['remotedesktop'] });
    return add('rdp', G2, 'リモート デスクトップ', '有効', 'warn', 'リモート デスクトップが有効です。外から PC を操作される入口になります。\n使っていなければ設定でオフにしてください。', { fix: ['remotedesktop'] });
  }
  guard(rdp);

  function smb1() {
    const s = T(sec.smb) ? sec.smb : {};
    if (has(s, 'smb1')) {
      if (T(s.smb1)) return add('smb1', G2, 'SMBv1（古いファイル共有）', '有効', 'bad', '古い SMBv1 が有効です。ランサムウェアが広がった過去のある危険なプロトコルです。\n「Windows の機能の有効化または無効化」で SMB 1.0 を無効にしてください。', { fix: ['optionalfeatures'] });
      return add('smb1', G2, 'SMBv1（古いファイル共有）', '無効', 'ok', '古い SMBv1 は無効です。');
    }
    const reg = mget(sec.reg, 'smb1Reg');
    if (reg === 0) return add('smb1', G2, 'SMBv1（古いファイル共有）', '無効', 'ok', '古い SMBv1 は無効です。');
    return add('smb1', G2, 'SMBv1（古いファイル共有）', '', 'unknown', '調べられませんでした。' + NOADM);
  }
  guard(smb1);

  function shares() {
    if (has(errs, 'shares')) return add('shares', G2, '共有フォルダ', '', 'unknown', '調べられませんでした。' + NOADM);
    const shs = L(sec.shares);
    if (!shs.length) return add('shares', G2, '共有フォルダ', 'なし', 'ok', 'この PC から共有しているフォルダはありません（C$ などの管理共有は除く）。');
    const kids = [];
    let worst = 'unknown';
    for (const s of shs) {
      const ev = L(s.acl).filter((a) => /everyone|全員/i.test(S(nn(a.who))) && ['Allow', '0'].includes(S(nn(a.type))));
      const rights = new Set(ev.map((a) => S(nn(a.right))));
      let st, nt;
      if (['Full', 'Change', 'FullControl'].some((r) => rights.has(r))) { st = 'bad'; nt = 'Everyone に変更・フル権限があります。誰でも書き換えできる状態です。'; }
      else if (ev.length) { st = 'warn'; nt = 'Everyone に読み取りを許しています。'; }
      else { st = 'unknown'; nt = '指定したユーザーにだけ共有されています。意図したものか確認してください。'; }
      kids.push({ name: s.name, value: '', status: st, note: nt });
      worst = st === 'bad' ? 'bad' : (st === 'warn' && worst !== 'bad' ? 'warn' : worst);
    }
    let note = `共有フォルダが ${shs.length} 件あります。`;
    if (worst === 'bad' || worst === 'warn') note += '\n誰でも読める・書ける設定のものがあります。不要なら共有を止めてください。';
    else note += '\n意図したものか確認し、不要なら共有を止めてください。';
    return add('shares', G2, '共有フォルダ', `${shs.length}件`, worst, note, { children: kids, icon: '📁' });
  }
  guard(shares);

  function ports() {
    if (has(errs, 'ports') && !T(sec.extPorts)) return add('ports', G2, '外から接続できるポート', '', 'unknown', '調べられませんでした。');
    const pl = sec.extPorts || [];
    const fw = nn(sec.fw445);
    let smb_open = null, smb_rules = [];
    if (isDict(fw) && pl.some((p) => p.port === 445)) {
      const act = new Set(L(fw.nets).map((n) => (n === 'DomainAuthenticated' ? 'Domain' : n)));
      const off = new Set(L(fw.fwoff));
      smb_rules = L(fw.rules).filter((r) => FW_NAME.test(S(T(r.name) ? r.name : '')));
      const hit = smb_rules.filter((r) => !T(r.prof) || L(r.prof).includes('All') || L(r.prof).some((x) => act.has(x)));
      smb_open = hit.length > 0 || [...act].some((x) => off.has(x));
    }
    const blocked = smb_open === false ? new Set([445]) : new Set();
    const risky = pl.filter((p) => has(RISK, p.port) && !blocked.has(p.port));
    const kids = [...pl].sort((a, b) => a.port - b.port).map((p) => ({
      name: `${p.port}`, value: T(p.proc) ? p.proc : '（不明）',
      status: has(RISK, p.port) && !blocked.has(p.port) ? 'warn' : 'unknown',
      note: (has(RISK, p.port) ? RISK[p.port] : '') + (blocked.has(p.port) ? '（ファイアウォールで受信を止めています）' : ''),
    }));
    const pfx = [];
    if (smb_open === true) {
      const names = smb_rules.filter((r) => !T(r.policy)).map((r) => r.name);
      if (names.length) {
        pfx.push(book.add('fw:smb-close', 'fw_rules', 'ファイル共有を閉じる',
          'ファイアウォールの「ファイルとプリンターの共有（SMB 受信）」など、TCP 445 の受信を許す規則をオフにします。' +
          '外から 445 に届かなくなります。この PC のフォルダや、この PC につないだプリンターを他の PC から使えなくなります。' +
          '「ファイル共有を元に戻す」で戻せます。', false, { op: 'disable', names }));
      }
    } else if (smb_open === false) {
      pfx.push(book.add('fw:smb-open', 'fw_rules', 'ファイル共有を元に戻す',
        'ファイアウォールの「ファイルとプリンターの共有（SMB 受信）」を、Windows の最初の状態' +
        '（プライベート ネットワークだけ許可）に戻します。', false, { op: 'enable', names: ['FPS-SMB-In-TCP'] }));
      pfx[pfx.length - 1].help = NEED[445];
    }
    add('ports-list', G2, '外から接続できるポート', `${pl.length}件`, 'unknown', '家の LAN から接続を待っているポートです（PC の中だけで使う物は除く）。開くと一覧が出ます。',
      { children: kids, icon: '🚪', lst: true, fix: pfx, help: PORT_HELP });
    if (risky.length) {
      const names = risky.map((p) => `${p.port}（${RISK[p.port]}）`).join('、');
      const fx = risky.some((p) => p.port === 3389) ? ['remotedesktop'] : [];
      return add('ports-risk', G2, '危険になりやすいポートが開いている', `${risky.length}件`, 'warn',
        `${names}が開いています。家の中だけで使うなら問題ありません。\n` + risky.filter((p) => has(NEED, p.port)).map((p) => NEED[p.port] + '\n').join('') +
        (smb_open === true && risky.some((p) => p.port === 445) ? '使っていなければ、「ファイル共有を閉じる」で閉じられます。'
          : '使っていなければ、その機能をオフにするか、ファイアウォールで閉じてください。'), { fix: fx });
    }
  }
  guard(ports);

  // ------------------------------------------------ 🔍 改ざんの確認
  function hosts() {
    const h = nn(sec.hosts);
    if (h === null) return add('hosts', G3, 'hosts ファイル', '', 'unknown', '読めませんでした。' + NOADM);
    if (!h.length) return add('hosts', G3, 'hosts ファイル', '書き換えなし', 'ok', 'hosts ファイルにコメント以外の行はありません。');
    const bad = new Set(h.filter((x) => (FAMOUS.test(x.host) && !T(x.blocked)) || SECURITY_DOM.test(x.host)));
    const kids = h.map((x) => ({
      name: x.host, value: T(x.blocked) ? 'ブロック（この PC 内に向ける）' : '別のアドレスへ向ける', status: bad.has(x) ? 'warn' : 'unknown', note: '',
    }));
    if (bad.size) {
      const nm = [...new Set([...bad].map((x) => x.host))].sort(cpCmp).slice(0, 5).join('、');
      return add('hosts', G3, 'hosts ファイル', `${h.length}行`, 'warn',
        `有名なサイトやセキュリティ関連のドメインが書き換えられています（${nm}）。偽サイトに誘導されたり、更新やウイルス対策が止められたりする恐れがあります。\n身に覚えがなければ、その行を削除してください。`, { children: kids });
    }
    return add('hosts', G3, 'hosts ファイル', `${h.length}行`, 'unknown', `hosts ファイルに ${h.length} 行あります。有名サイトの書き換えは見つかりませんでした。広告ブロックなど自分で入れた物なら問題ありません。開くと一覧が出ます。`,
      { children: kids, icon: '📝', lst: true });
  }
  guard(hosts);

  function dns() {
    const ds = nn(sec.dns);
    if (ds === null) return add('dns', G3, 'DNS サーバー', '', 'unknown', '調べられませんでした。');
    const kids = [], labels = [];
    let unk = false;
    for (const a of ds) {
      const ls = a.labels || [];
      if (!ls.length) continue;
      const names = [];
      for (const [lab, ok] of ls) {
        if (!names.includes(lab)) names.push(lab);
        if (T(ok) && !labels.includes(lab)) labels.push(lab);
      }
      const bad = ls.some(([, ok]) => !T(ok));
      unk = unk || bad;
      kids.push({ name: a.alias, value: names.join('、'), status: bad ? 'unknown' : 'ok', note: bad ? '公開の DNS ですが、どこのものか判断できません。プロバイダの DNS なら問題ありません。' : '' });
    }
    if (!kids.length) return add('dns', G3, 'DNS サーバー', '', 'unknown', 'DNS サーバーの設定が見つかりませんでした。');
    if (unk) {
      return add('dns', G3, 'DNS サーバー', '確認が必要', 'unknown', 'どこの DNS か判断できない設定があります。プロバイダの DNS なら問題ありませんが、身に覚えがなければ設定を確認してください。開くと一覧が出ます。',
        { children: kids, fix: ['network'], icon: '🧭' });
    }
    return add('dns', G3, 'DNS サーバー', labels.join('、'), 'ok', 'ルーター・プロバイダ・有名な公開 DNS だけを使っています。', { children: kids });
  }
  guard(dns);

  function proxy() {
    const r = sec.reg || {};
    const wi = r.wininet || {}, wh = S(T(sec.winhttp) ? sec.winhttp : '');
    const found = [];
    if (nn(wi.enable) === 1) found.push('Windows のプロキシ' + (T(wi.server) && /^[\p{L}\p{N}_.:\-;=]+$/u.test(S(wi.server)) ? `（${S(wi.server)}）` : ''));
    if (T(wi.pac)) found.push('自動構成スクリプト（PAC）');
    const direct = /Direct access|直接アクセス/.test(wh);
    if (wh && !direct && /Proxy Server|プロキシ/.test(wh)) found.push('WinHTTP のプロキシ');
    if (!found.length) return add('proxy', G3, 'プロキシ', 'なし', 'ok', '通信を中継するプロキシは設定されていません。');
    return add('proxy', G3, 'プロキシ', '設定あり', 'warn',
      '通信の中継先が設定されています：' + found.join('、') + '。\n通信を盗み見るために設定される手口があります。VPN・Tailscale・会社の指示などで自分で設定したなら問題ありません。身に覚えがなければ設定を確認してください。', { fix: ['proxy'] });
  }
  guard(proxy);

  function certs() {
    let c = nn(sec.certs);
    if (!T(c)) return add('certs', G3, 'ルート証明書', '', 'unknown', '調べられませんでした。');
    // 集める側（ps/collect/security.ps1）に Microsoft の一覧の控えがまだ無いとき（初回）は、全部の証明書が `all` で来る。ページが取った ctx.authroot と、ここで照合する
    if ((nn(c.ref) === null || c.ref === 0) && isDict(c.all) && ctx && Array.isArray(ctx.authroot) && ctx.authroot.length) {
      const ref = new Set(ctx.authroot.map((x) => pyLower(x)));
      const unk = (l) => L(l).filter((x) => !ref.has(pyLower(x.t)));
      c = { lm: unk(c.all.lm), cu: unk(c.all.cu), ref: ref.size, lmn: c.lmn, cun: c.cun };
    }
    if (nn(c.ref) === null || c.ref === 0) {
      return add('certs', G3, 'ルート証明書', `${(c.lmn ?? 0) + (c.cun ?? 0)}件`, 'unknown',
        'Microsoft の信頼されたルート一覧を取得できず、照合できませんでした。通信できる状態でもう一度チェックしてください。');
    }
    const cu_x = c.cu || [];
    const lm_x = (c.lm || []).filter((x) => !pyUpper(x.s).startsWith('CN=MICROSOFT'));
    const lm_t = new Set((c.lm || []).map((x) => x.t));
    const cu_only = cu_x.filter((x) => !lm_t.has(x.t));
    const cu_both = cu_x.filter((x) => lm_t.has(x.t));
    const nm = (x) => {
      const m = /CN=([^,]+)/.exec(x.s) || /O=([^,]+)/.exec(x.s);
      return stripChars(cpSlice(m ? m[1] : x.s, 50), '" ');
    };
    const total = c.lmn ?? 0;
    const kids = lm_x.map((x) => ({ name: nm(x), value: 'このPC全体', status: 'unknown', note: `有効期限 ${T(x.e) ? S(x.e) : '不明'}` }));
    for (const x of cu_x) {
      if (cu_only.includes(x) || !cu_both.includes(x)) {
        kids.push({ name: nm(x), value: '現在のユーザー', status: cu_only.includes(x) ? 'warn' : 'unknown', note: `有効期限 ${T(x.e) ? S(x.e) : '不明'}` });
      }
    }
    const base = `ルート証明書 ${total} 件を、Microsoft の公開情報と照合しました。`;
    if (cu_only.length) {
      add('certs-user', G3, 'あとから足されたルート証明書', `${cu_only.length}件`, 'warn',
        `現在のユーザーだけに足された証明書：${cu_only.slice(0, 4).map(nm).join('、')}。\n開発用や会社の証明書であれば問題ありません。\n身に覚えがなければ、通信を盗み見る目的の恐れがあります。`);
    }
    if (kids.length) {
      return add('certs', G3, 'ルート証明書', `一覧に無い ${kids.length}件`, 'unknown',
        base + '\n公開情報に載っていないものを並べます。\nウイルス対策・VPN・開発ツールが足す場合も多いので、心当たりの無い物だけ確認してください。',
        { children: kids, icon: '📜', lst: true });
    }
    return add('certs', G3, 'ルート証明書', 'すべて一覧にあり', 'ok', base + '\nすべて公開情報に載っていました。');
  }
  guard(certs);

  function autostart() {
    const a = nn(sec.autostart);
    if (a === null) return add('autostart', G3, '自動起動の設定', '', 'unknown', '調べられませんでした。');
    // 署名が無い・壊れている・信頼されないものだけ（スクリプトなど確かめられない物は言わない）
    const bad = a.filter((e) => T(e.risky) && ['NotSigned', 'HashMismatch', 'NotTrusted'].includes(nn(e.sig)));
    const kids = a.map((e) => ({ name: e.name, value: e.file, status: bad.includes(e) ? 'warn' : 'unknown', note: e.src + (bad.includes(e) ? ' ／ 署名なし。Temp・Downloads などにあります' : '') }));
    if (bad.length) {
      add('autostart-risk', G3, '署名のない自動起動', `${bad.length}件`, 'warn',
        `Temp・Downloads などに置かれた、署名のないプログラムが自動起動に登録されています：${bad.slice(0, 4).map((e) => e.name).join('、')}。\n身に覚えがなければ、スタートアップ アプリでオフにして、ファイルを調べてください。`, { fix: ['startupapps'] });
    }
    return add('autostart', G3, '自動起動の設定', `${a.length}件`, 'unknown',
      `サインインや時刻で自動起動する登録が ${a.length} 件あります（Microsoft の予約タスクは除く）。開くと一覧が出ます。`, { children: kids, icon: '🚀', lst: true });
  }
  guard(autostart);

  function extensions() {
    const x = nn(sec.extensions);
    if (x === null) return add('ext', G3, 'ブラウザの拡張機能', '', 'unknown', '調べられませんでした。');
    const bad = x.filter((e) => T(e.offStore));
    const kid = (e) => {
      const pl = e.places || [];
      const where = pl.map((p) => p.profileName).join('・');
      const k = {
        name: e.name, value: `${e.browser} ${e.ver}`.trim(), status: T(e.offStore) ? 'warn' : 'unknown',
        note: [(T(e.offStore) ? e.why : '') + (T(e.disabled) ? '（無効）' : ''), where ? `入っているプロフィール：${where}` : ''].filter((t) => t).join('\n'),
      };
      const fx = [];
      for (const p of pl) {
        let f;
        if (T(e.store) && T(e.id)) f = book.extPage(e.browser, p.profile, e.id, e.store, p.profileName);
        else if (e.browser === 'Chrome' || e.browser === 'Edge') f = book.browserProfile(e.browser, p.profile, p.profileName);
        else f = null;
        if (f) fx.push(f);
      }
      if (fx.length) k.fixes = fx;
      return k;
    };
    const kids = x.map(kid);
    if (bad.length) {
      add('ext-risk', G3, 'ストア外から入った拡張機能', `${bad.length}件`, 'warn',
        `ストアを通さずに入った拡張機能があります：${bad.slice(0, 4).map((e) => e.name).join('、')}。\n拡張機能は閲覧内容を読めます。身に覚えがなければブラウザの拡張機能の画面から削除してください。`);
    }
    if (!x.length) return add('ext', G3, 'ブラウザの拡張機能', 'なし', 'ok', 'Chrome・Edge・Firefox に拡張機能は入っていません。');
    return add('ext', G3, 'ブラウザの拡張機能', `${x.length}件`, 'unknown',
      `Chrome・Edge・Firefox に拡張機能が ${x.length} 件入っています（ほかのプロフィールの分も含む）。使っていない物は削除すると安全です。\n「〇〇で開く」を押すと、そのプロフィールで拡張機能のストアのページが開きます。「Chrome から削除」（Edge は「削除」）で消せます。`,
      { children: kids, icon: '🧩', lst: true });
  }
  guard(extensions);

  function profiles() {
    const x = nn(sec.profiles);
    if (!T(x)) return;
    const cnt = new Map();
    const key = (p) => p.browser + '\u0000' + p.name;
    for (const p of x) cnt.set(key(p), (cnt.get(key(p)) || 0) + 1);
    const lastOf = (p) => (T(p.last) ? p.last : '0');
    const sorted = x.map((p, i) => [p, i]).sort((A, B) => cpCmp(A[0].browser, B[0].browser) || cpCmp(lastOf(A[0]), lastOf(B[0])) || A[1] - B[1]).map((z) => z[0]);
    const kids = [];
    for (const p of sorted) {
      const k = {
        name: p.name + (cnt.get(key(p)) > 1 ? `（フォルダ ${p.profile}）` : ''), value: `${p.browser}・最後に使った日 ${T(p.last) ? p.last : '不明'}`, status: 'unknown',
        note: T(p.current) ? '最後に開いたプロフィール' : '',
      };
      if (p.count > 1) {
        const f = book.profileRemove(p.browser, p.profile, p.name, T(p.current));
        if (f) k.fixes = [f];
      }
      kids.push(k);
    }
    return add('profiles', G3, 'ブラウザのプロフィール', `${x.length}件`, 'unknown',
      'Chrome・Edge のプロフィール（使い分けている顔）の一覧です。古い順に並べています。\n' +
      '「このプロフィールを消す」は、ブラウザを全部閉じてから押してください。フォルダはごみ箱へ移すので、ごみ箱から戻せます。',
      { children: kids, icon: '👤', lst: true });
  }
  guard(profiles);

  // ------------------------------------------------ 👤 アカウント・Wi-Fi
  function autologon() {
    const a = mget(sec.reg, 'autologon') || {};
    if (T(a.pwdExists)) {
      return add('autologon', G4, '自動ログイン', 'パスワードが保存されている', 'bad',
        '自動ログイン用のパスワードがレジストリに平文で保存されています（値は読んでいません）。誰でも読める状態です。\nサインイン オプションで自動ログインをやめ、保存された値を削除してください。', { fix: ['signin'] });
    }
    if (nn(a.auto) === '1') return add('autologon', G4, '自動ログイン', 'オン', 'warn', 'パスワード無しで自動サインインする設定です。PC を拾われると、そのまま使われます。\nサインイン オプションで見直してください。', { fix: ['signin'] });
    return add('autologon', G4, '自動ログイン', 'オフ', 'ok', '自動サインインの設定はありません。');
  }
  guard(autologon);

  function accounts() {
    const ac = T(sec.accounts) ? sec.accounts : {};
    if (!T(ac)) return add('accounts', G4, 'アカウント', '', 'unknown', '調べられませんでした。');
    if (ac.guest === true) add('guest', G4, 'Guest アカウント', '有効', 'warn', 'Guest アカウントが有効です。誰でもサインインに使える入口になります。\nアカウントの設定で無効にしてください。', { fix: ['otherusers'] });
    else if (ac.guest === false) add('guest', G4, 'Guest アカウント', '無効', 'ok', 'Guest アカウントは無効です。');
    const np = L(ac.noPass);
    if (np.length) add('nopass', G4, 'パスワード不要のアカウント', `${np.length}件`, 'warn', `パスワードが不要なアカウントがあります：${np.slice(0, 4).join('、')}。\nパスワードを設定するか、使っていなければ削除してください。`, { fix: ['otherusers'] });
    else if (!has(ac, 'noPassErr')) add('nopass', G4, 'パスワード不要のアカウント', 'なし', 'ok', 'パスワード不要で使えるアカウントはありません。');
    if (has(ac, 'admins')) {
      const n = ac.admins;
      add('admins', G4, '管理者グループ', `${n}人`, n <= 2 ? 'ok' : 'unknown', `管理者グループのメンバーは ${n} 人です。` + (n <= 2 ? '' : '普段使いのアカウントは標準ユーザーにすると、乗っ取られたときの被害を抑えられます。'));
    }
  }
  guard(accounts);

  function wifi() {
    const w = nn(sec.wifi);
    if (!T(w) || !T(w.hasIface)) return;
    const cur = w.cur || [];
    const isOpen = (a, ci) => /^(open|オープン)$/i.test(a) && /^(none|なし)$/i.test(ci);
    if (cur.length) {
      const c = cur[0];
      const a = c.auth, ci = c.cipher;
      const none = isOpen(a, ci);
      const wep = /wep/i.test(a + ci);
      const wpa1 = (/^WPA-|^WPA\b/i.test(a) && !/WPA[23]/i.test(a)) || /tkip/i.test(ci);
      let st, nt;
      if (none || wep) { st = 'bad'; nt = (none ? '暗号化なし' : 'WEP（破られやすい）') + 'の Wi-Fi につながっています。通信が丸見えになる恐れがあります。\nWPA2 以上の Wi-Fi につなぎ直してください（つなぐなら VPN を）。'; }
      else if (wpa1) { st = 'warn'; nt = '古い暗号方式（WPA / TKIP）の Wi-Fi につながっています。\nルーターの設定を WPA2 か WPA3 に変えてください。'; }
      else { st = 'ok'; nt = '暗号化は ' + a + ' / ' + ci + ' です。'; }
      add('wifi-cur', G4, 'いまつないでいる Wi-Fi', `${c.ssid}（${a}）`, st, nt, { fix: ['wifi'] });
    } else {
      add('wifi-cur', G4, 'いまつないでいる Wi-Fi', 'つないでいない', 'unknown', 'いまは Wi-Fi につながっていないので、暗号化は調べていません。');
    }
    const weak = [];
    for (const s of w.saved || []) {
      const a = s.auth ?? '', ci = s.cipher ?? '';
      if (isOpen(a, ci) || /wep/i.test(a + ci)) weak.push(s);
    }
    if (weak.length) {
      const kids = weak.map((s) => ({ name: s.ssid, value: !/wep/i.test(s.auth + s.cipher) ? '暗号化なし' : 'WEP', status: 'warn', note: '' }));
      return add('wifi-saved', G4, '保存済みの暗号化なし Wi-Fi', `${weak.length}件`, 'warn',
        `暗号化されていない Wi-Fi が ${weak.length} 件保存されています。同じ名前の偽の Wi-Fi に自動でつながる恐れがあります。\n使わない物は削除してください。開くと一覧が出ます。`, { children: kids, fix: ['wifisaved'] });
    }
    if (T(w.saved)) return add('wifi-saved', G4, '保存済みの Wi-Fi', `${w.saved.length}件`, 'ok', '暗号化のない Wi-Fi は保存されていません。');
  }
  guard(wifi);
  return rows;
}
