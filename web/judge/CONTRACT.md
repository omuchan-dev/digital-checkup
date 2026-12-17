# web/judge 契約（モジュール間の名前と形）

全部 ES module。DOM・fetch・Node API は使わない。入力（facts/ctx/rules）は**書き換えない**。
Python の挙動に合わせる（`sorted`/`dict` 順/`str.lower`/`round`）。`today` は `ctx.today`（'YYYY-MM-DD'）だけを使う（`new Date()` 禁止）。

## 共通の入力
- `facts` / `ctx`：tests/tools/to-facts.mjs の形。
- `env`（build.js が作り、software/jvn 系に渡す）：`{ ctx, today, matcher, jvnOk, jvnN }`
  - `matcher`：jvn.js の `getMatcher(ctx)` の第1戻り値（無ければ null）。`jvnOk`：第2戻り値。`jvnN = {software:0,devices:0,lan:0}`（カウンタ。呼び出し側が += 1 する）
- `rep`（旧 report.json の代わり）：`{...facts, software:{items:soft}}`。`soft` は下の `readSoftware(facts)` の結果から、ghost の残骸を除いた物。

## common.js（build.js 担当。ここから import してよい）
`item(id, group, name, value, status, note, eol=null, howto='')` / `MAP` / `HOWTO` / `RUNTIME_PRODS` /
`daysTo(eol, today)` / `judgeEol(eol, today)` → `[status, note, eolStr]` /
`jvnNote(r, ver)` / `JVN_HOW` / `swAge(d)` / `pubKey(p)` / `normName(s)` / `normVendor(s)` / `scrub(o)` /
`vtuple(v)`（数字の並び）/ `cmpTuple(a,b)`（Python のタプル比較）/ `cmpStr(a,b)`（Python の文字列比較＝コードポイント順）/
`pyLower(s)` / `pyRound(x)`（銀行丸め）/ `pairKey(name, ver)`（= `name + '\u0000' + ver`。Python の `(name, ver)` タプルキーの代わり）/ `isoDays(a,b)`

## book.js（book 担当）
- `export class Book { constructor(); add(id, kind, label, desc, bulk=false, spec={}); tool(key,label,desc); settings(key,uri,label,desc); /* …旧 Python 版の Book の他メソッドも同名 camelCase */ actions }`
  - `actions`：`{id: {kind,label,desc,bulk,...spec}}`（Python の dict と同じ。挿入順を保つ）
  - `add` の戻り：`{id, kind, label, desc, bulk}`（Python と同じ）
  - `new Book()` は引数なし。`needReinstall`/`listRows` はあとからプロパティで渡される：`book.needReinstall = facts.session.needReinstall; book.listRows = ...`（annotate 内で自分で作る Book は自分で設定）
- `export function annotate(items, rep, rules, routerSrc, ctx)` → `[acts, fst]`（`rows`/`listRows` は `rep.winget` を自分で解析/使用。`rep.software.items` と `rep.router` と `rep.uninstall` `rep.session` を読む）
  - 呼び出し側の `items` は破壊的に直してよい（Python と同じ）。`acts` は `{id:{kind,label,desc,bulk,...}}`。`fst` は `{wingetRegistered, wingetListRows, wingetListOk, wingetOk, ...}`

## security.js（security 担当）
- `export function buildSecurity(sec, item, book, ctx)` → 行の配列（失敗時は `[]`）。`book` は上の Book。`book.actions` は build.js が `secActs` として回収する。

## ghost.js（ghost 担当）
- `export function scanGhosts(facts, ctx)` → `[{hive,view,sub,name,version,reason,...}]`（旧 `旧 Python 版の scan()`、`name.strip().lower()` 昇順）。
  build.js が行（`ghost-N`・`gh:N`・`ghost:all`・info）を作る。`keys` は actions に入れない（`keys` は build で捨てる）。
- `export function parents(facts, ctx)` → `Map<pairKey(name,ver), 親アプリ名>`（旧 `旧 Python 版の parents()`）
- `export function allEntries(facts, ctx)` → `[{name, version, hidden, sub, bpk, ...}]`（旧 `_all_entries()`）

## software.js（software 担当）
- `export function readSoftware(facts)` → `[{name, version, publisher, installDate}]`（旧 `report.software.items` と同じ中身・順）
- `export function softwareItems(soft, rules, env)` → `[items, consumed]`（`rules` = `ctx.rules.software`。`consumed` は `Set<オブジェクト>`＝`soft` の要素の同一性）
- `export function softwareListItems(soft, consumed, env)` → items（`jvn-sw-…`/`sw-N`）
- `export function regroupSoftware(items)` → `{bad,upd,latest,unknown}`
- `export function nestComponents(items, facts, ctx)` → items（旧 `nest_components`。`ghost.js` の `parents`/`allEntries` を使う）

## jvn.js（jvn 担当）
- `export function getMatcher(ctx)` → `[matcher|null, ok]`。`matcher.match(name, publisher, version, {extraNames:[]})` → `null | {status:'bad'|'warn', count, ids, definite, aff}`
- ★ build.js 側の peripherals/lan は `matcher.match(...)` を上のシグネチャで呼ぶ。

## winget.js / wgsearch.js
- annotate（book.js）から呼ばれる側。build.js は直接呼ばない。名前は book 担当と winget/wgsearch 担当で決める。

## build.js（build.js 担当）
- `export function build(facts, ctx)` → `{note, generated, stats, items, catdesc, catfix, device, ghost?, actions, actionsSpec}`（`actions` と `actionsSpec` は同じ物：`{id:{kind,label,desc,bulk}}`）
- `windows.js: windowsItems(facts, ctx)`, `browsers.js: browserItems(facts, ctx)`, `router.js: routerItem(facts, rules, ctx) → [item, routerSrc]`,
  `peripherals.js: peripheralItems(facts, env)`, `lan.js: lanItems(facts, env) → [items, stats]`, `bluetooth.js: bluetoothItems(facts)`, `device.js: deviceOut(facts)`
