// promo.test.mjs: 買い替えリンクが bad / warn のときだけ付くことの確認。  node --test tests/promo.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'promo.js'), 'utf8');
const load = (id) => { const w = {}; vm.runInNewContext(src, { window: w }); w.PROMO.config.affiliateId = id; return w.PROMO; };

test('bad / warn のルーターと OS にだけリンクが付く。ok・unknown には付かない', () => {
  const P = load('TESTID');
  assert.ok(P.linkFor({ id: 'router', group: 'ルーター', status: 'bad', eol: '2020-01-01' }));
  assert.ok(P.linkFor({ id: 'router', group: 'ルーター', status: 'warn', eol: null }));
  assert.ok(P.linkFor({ id: 'os', status: 'bad' }));
  for (const st of ['ok', 'unknown', undefined]) {
    assert.equal(P.linkFor({ id: 'router', group: 'ルーター', status: st }), null);
    assert.equal(P.linkFor({ id: 'os', status: st }), null);
  }
});
test('ID が空なら出さない。対象外の項目にも付かない', () => {
  assert.equal(load('').linkFor({ id: 'router', status: 'bad' }), null);
  assert.equal(load('X').linkFor({ id: 'x', group: 'アプリ', status: 'bad' }), null);
});
test('URL に診断内容（型番など）が入らない', () => {
  const l = load('TESTID').linkFor({ id: 'router', group: 'ルーター', status: 'bad', eol: '2020-01-01', name: 'ABC-1234', value: 'FW 1.0.2' });
  assert.ok(!/ABC|1234|1\.0\.2/.test(decodeURIComponent(l.url)));
});
test('買い替えを勧めていない項目には出さない（更新ありの bad・OS の warn）', () => {
  const P = load('TESTID');
  assert.equal(P.linkFor({ id: 'router', group: 'ルーター', status: 'bad', eol: null }), null);
  assert.equal(P.linkFor({ id: 'router', group: 'ルーター', status: 'bad', eol: '2999-01-01' }), null);
  assert.equal(P.linkFor({ id: 'os', status: 'warn' }), null);
});
