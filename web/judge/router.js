// router.js: 旧 Python 版の router_item。戻り値は [item, routerSrc]（routerSrc は 旧 Python 版の annotate に渡す）。
import { item, norm, cmpTuple, vtuple, daysTo, isoDays } from './common.js';

const G = 'ルーター';
const py = (v) => (Array.isArray(v) ? v : []);

export function routerItem(facts, rules, ctx) {
  const today = ctx.today;
  const r = facts.router || {};
  const inner = r.router || {};
  const dev = py(inner.ssdp)[0] || {};
  const http = inner.http || {};
  let num = dev.modelNumber || '';
  const fwv = dev.firmware && typeof dev.firmware === 'object' ? Object.values(dev.firmware) : [];
  let fw = fwv.length ? fwv.map(String).join(', ') : null;
  const mv = /version\s*([\d.]+)/i.exec(num);
  if (mv) { fw = fw || mv[1]; num = ''; }
  const model = dev.modelName || num || null;
  const maker = dev.manufacturer ? (dev.manufacturer.trim().split(/\s+/)[0] || '') : '';
  const hay = norm([model || '', http.title || '', py(http.modelHint).join(' ')].join(' '));
  let hit = null;
  for (const row of (rules && rules.routers) || []) {
    const nm = norm(row.model);
    if (nm && hay.includes(nm)) { hit = row; break; }
  }
  let shown = [maker, model].filter(Boolean).join(' ') || (http.title || '');
  let src = null;
  if (hit) { shown = `${hit.maker} ${hit.model}`; src = hit.source ?? null; }
  const value = shown ? shown + (fw ? `／ファーム ${fw}` : '') : '不明';
  const R = (it) => [it, src];
  if (!hit) {
    if (!shown) return R(item('router', G, 'ルーター', '不明', 'unknown', '型番を読めませんでした。', null, '機器のラベルで型番を確認し、メーカーのサポートページを見てください。'));
    return R(item('router', G, 'ルーター', value, 'unknown', 'この型番はまだ表に無い。', null, 'メーカーのサポートページで最新ファームとサポート終了を確認してください。'));
  }
  const howfw = '管理画面かメーカーのサポートページでファームを更新してください。';
  if (hit.eol && daysTo(hit.eol, today) < 0) return R(item('router', G, 'ルーター', value, 'bad', 'サポートが終了しています。', hit.eol, '後継機種への買い替えを検討してください。'));
  const eol = hit.eol ?? null;
  if (!fw) return R(item('router', G, 'ルーター', value, 'unknown', 'ファームのバージョンを読めませんでした。', eol, `管理画面でファームのバージョンを確認してください（最新は ${hit.latest_fw}）。`));
  if (cmpTuple(vtuple(fw), vtuple(hit.latest_fw)) < 0) return R(item('router', G, 'ルーター', value, 'bad', `更新あり（最新 ${hit.latest_fw}、今は ${fw}）。`, eol, howfw));
  const since = isoDays(today, hit.latest_fw_date);
  if (since >= 730) {
    const yrs = Math.floor(since / 365);
    return R(item('router', G, 'ルーター', value, 'warn', `ファームは最新ですが、最後の更新から${yrs}年（${hit.latest_fw_date}）。`, eol, '更新が止まっている可能性があります。後継機種の検討をおすすめします。'));
  }
  return R(item('router', G, 'ルーター', value, 'ok', 'ファームは最新です。', eol, ''));
}
