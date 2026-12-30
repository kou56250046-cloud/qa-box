// js/sources.js: 印・名前・取り戻し・_index.json の読み方（AC-06・07・09・10・10b・19・21）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
globalThis.QbUtil = require('../js/util.js');
const S = require('../js/sources.js');

const F = { size: 100, lastModified: 1000 };
const T1 = '2026-12-29T01:00:00.000Z', T2 = '2026-12-29T02:00:00.000Z';
const conv = (o) => Object.assign({ kind: 'convert', md: '資料_a.xlsx.md', src: { size: 100, mtime: 1000 }, convertedAt: T1, chars: 10 }, o);
const head = (name, rel) => `# 資料: ${name}\n\n- 元の場所: ${rel}\n- 元の更新: 2026-12-20 18:02\n`;

test('変換の印（design の表の各行）', () => {
  assert.equal(S.convMark(null, F, false), 'new');
  assert.equal(S.convMark(conv(), F, false), 'nomd');
  assert.equal(S.convMark(conv({ src: null }), F, true), 'upd', '取り戻した項目');
  assert.equal(S.convMark(conv(), { size: 101, lastModified: 1000 }, true), 'upd');
  assert.equal(S.convMark(conv(), { size: 100, lastModified: 2000 }, true), 'upd');
  assert.equal(S.convMark(conv(), F, true), 'ok');
});

test('入れた印（design の表の各行）', () => {
  // 変換する資料
  assert.equal(S.enterMark('convert', null, F, false), 'none', '新規は押せない');
  assert.equal(S.enterMark('convert', conv({ entered: { size: 100, mtime: 1000, md: T1 } }), F, false), 'none', 'md が無いは押せない');
  assert.equal(S.enterMark('convert', conv(), F, true), 'unchecked');
  assert.equal(S.enterMark('convert', conv({ convertedAt: T2, entered: { size: 100, mtime: 1000, md: T1 } }), F, true), 'changed');
  assert.equal(S.enterMark('convert', conv({ entered: { size: 100, mtime: 1000, md: T1 } }), F, true), 'entered');
  assert.equal(S.enterMark('convert', conv({ entered: { size: 100, mtime: 1000, md: T1 } }), { size: 999, lastModified: 5 }, true), 'entered',
    '元が変わっても作り直す前は入れたのまま（変換の印が更新ありになる）');
  // そのまま入れる資料
  assert.equal(S.enterMark('asis', null, F, false), 'unchecked');
  assert.equal(S.enterMark('asis', { kind: 'asis', src: null }, F, false), 'unchecked');
  assert.equal(S.enterMark('asis', { kind: 'asis', entered: { size: 100, mtime: 999 } }, F, false), 'changed');
  assert.equal(S.enterMark('asis', { kind: 'asis', entered: { size: 100, mtime: 1000 } }, F, false), 'entered');
});

test('既定の絞り込み（todo）', () => {
  assert.equal(S.todo('convert', 'new', 'none'), true);
  assert.equal(S.todo('convert', 'upd', 'entered'), true);
  assert.equal(S.todo('convert', 'ok', 'unchecked'), true);
  assert.equal(S.todo('convert', 'ok', 'changed'), true);
  assert.equal(S.todo('convert', 'ok', 'entered'), false);
  assert.equal(S.todo('asis', null, 'unchecked'), true);
  assert.equal(S.todo('asis', null, 'changed'), true);
  assert.equal(S.todo('asis', null, 'entered'), false);
});

test('rows: 2 つの表・元が無い・押せるか', () => {
  const index = S.empty();
  index.items['03\\A.xlsx'] = conv({ md: '資料_A.xlsx.md', entered: { size: 100, mtime: 1000, md: T1 } });
  index.items['03\\B.xlsx'] = conv({ md: '資料_B.xlsx.md' });
  index.items['07\\消えた.xlsx'] = conv({ md: '資料_消えた.xlsx.md' });
  const files = [
    { rel: '03\\A.xlsx', size: 100, lastModified: 1000, group: 'convert', format: 'xlsx' },
    { rel: '03\\B.xlsx', size: 100, lastModified: 1000, group: 'convert', format: 'xlsx' },
    { rel: '03\\C.html', size: 5, lastModified: 5, group: 'convert', format: 'html' },
    { rel: '06\\要件.pdf', size: 9, lastModified: 9, group: 'asis' },
    { rel: '06\\x.png', size: 9, lastModified: 9, group: 'other' }
  ];
  const r = S.rows(files, index, ['資料_A.xlsx.md', '資料_消えた.xlsx.md']);
  assert.deepEqual(r.convert.map((x) => [x.rel, x.conv, x.enter, x.canEnter, x.todo]), [
    ['03\\A.xlsx', 'ok', 'entered', true, false],
    ['03\\B.xlsx', 'nomd', 'none', false, true],
    ['03\\C.html', 'new', 'none', false, true]
  ]);
  assert.deepEqual(r.asis.map((x) => [x.rel, x.enter, x.canEnter, x.todo]), [['06\\要件.pdf', 'unchecked', true, true]]);
  assert.deepEqual(r.missing, ['07\\消えた.xlsx']);
  assert.deepEqual(S.needConvert(r.convert).map((x) => x.rel), ['03\\B.xlsx', '03\\C.html']);
  // 大文字小文字だけ違う位置は同じ項目
  const r2 = S.rows([{ rel: '03\\a.XLSX', size: 100, lastModified: 1000, group: 'convert' }], index, ['資料_A.xlsx.md']);
  assert.equal(r2.convert[0].conv, 'ok');
});

test('名前: _2・大文字小文字・決めた名前は変わらない・人のファイルを避ける・_999 で null・200 字', () => {
  const index = S.empty();
  assert.equal(S.assignName('03\\仕様.xlsx', index, []), '資料_仕様.xlsx.md');
  index.items['03\\仕様.xlsx'] = conv({ md: '資料_仕様.xlsx.md' });
  assert.equal(S.assignName('04\\仕様.xlsx', index, ['資料_仕様.xlsx.md']), '資料_仕様.xlsx_2.md');
  // 03\A.xlsx と 04\a.xlsx
  index.items['03\\A.xlsx'] = conv({ md: '資料_A.xlsx.md' });
  assert.equal(S.assignName('04\\a.xlsx', index, ['資料_A.xlsx.md']), '資料_a.xlsx_2.md');
  // 一度決めた名前は変わらない（ほかに同じ名前が増えても）
  assert.equal(S.assignName('03\\A.xlsx', index, ['資料_A.xlsx.md', '資料_a.xlsx_2.md']), '資料_A.xlsx.md');
  // 項目に無い既存のファイル（① の md・人が置いたもの）を避ける
  assert.equal(S.assignName('05\\手順.html', index, ['資料_手順.HTML.md'.replace('HTML', 'html')]), '資料_手順.html_2.md');
  // _999 まで埋まると null
  const full = ['資料_x.xlsx.md'];
  for (let i = 2; i <= 999; i++) full.push(`資料_x.xlsx_${i}.md`);
  assert.equal(S.assignName('x.xlsx', S.empty(), full), null);
  // 200 字を超えると元の名前の後ろを切る
  const long = 'あ'.repeat(300) + '.xlsx';
  const n = S.assignName(long, S.empty(), []);
  assert.equal(Array.from(n).length, 200);
  assert.ok(n.startsWith('資料_あ') && n.endsWith('.md'));
  const n2 = S.assignName('b\\' + long, S.empty(), [n]);
  assert.equal(Array.from(n2).length, 200);
  assert.ok(n2.endsWith('_2.md'));
});

test('取り戻し: 先頭が合うものだけ。同じ rel は名前の順で最初だけ。印は更新あり', () => {
  const index = S.empty();
  index.items['03\\既知.xlsx'] = conv({ md: '資料_既知.xlsx.md' });
  const names = ['資料_仕様.xlsx_2.md', '案件ボード_20261229.md', '資料_既知.xlsx.md', '資料_仕様.xlsx.md', '資料_人のメモ.md', 'メモ.txt'];
  const list = S.untracked(index, names);
  assert.deepEqual(list, ['資料_人のメモ.md', '資料_仕様.xlsx.md', '資料_仕様.xlsx_2.md']);
  const heads = {
    '資料_仕様.xlsx.md': head('仕様.xlsx', '03\\仕様.xlsx'),
    '資料_仕様.xlsx_2.md': head('仕様.xlsx', '03\\仕様.xlsx'),
    '資料_人のメモ.md': '# メモ\n\n- 元の場所: 03\\x.xlsx\n'
  };
  const got = S.reclaim(index, list.map((name) => ({ name, head: heads[name] })));
  assert.deepEqual(got, ['03\\仕様.xlsx']);
  assert.equal(index.items['03\\仕様.xlsx'].md, '資料_仕様.xlsx.md');
  const r = S.rows([{ rel: '03\\仕様.xlsx', size: 1, lastModified: 1, group: 'convert' }], index, names);
  assert.equal(r.convert[0].conv, 'upd');
  assert.equal(r.convert[0].enter, 'unchecked');
  // 空でない最初の行が「元の場所」でなければ取り戻さない
  assert.equal(S.parseHead('# 資料: a.xlsx\n\n- 形式: x\n- 元の場所: a.xlsx'), null);
  assert.equal(S.parseHead(String.fromCharCode(0xFEFF) + '# 資料: a.xlsx\r\n- 元の場所: 03\\a.xlsx\r\n').rel, '03\\a.xlsx');
  // 既に項目がある rel は取り戻さない
  const i2 = S.empty();
  i2.items['03\\仕様.xlsx'] = conv({ md: '資料_仕様.xlsx_3.md' });
  assert.deepEqual(S.reclaim(i2, [{ name: '資料_仕様.xlsx.md', head: heads['資料_仕様.xlsx.md'] }]), []);
});

test('md だけ書いて _index.json の前に止まっても、次の回に _2 ができない', () => {
  const index = S.empty();
  const rel = '03\\仕様.xlsx';
  const name = S.assignName(rel, index, []);
  const sources = [name]; // md だけ書けた
  // 次の回: _index.json は空のまま
  const next = S.empty();
  S.reclaim(next, S.untracked(next, sources).map((n) => ({ name: n, head: head('仕様.xlsx', rel) })));
  assert.equal(S.assignName(rel, next, sources), name);
});

test('変換の記録と「入れた」', () => {
  const index = S.empty();
  index.items['03\\A.xlsx'] = conv({ entered: { size: 100, mtime: 1000, md: T1, at: T1 } });
  const it = S.recordConverted(index, '03\\a.xlsx', { md: '資料_a.xlsx.md', size: 200, mtime: 3000, chars: 5, now: Date.parse(T2) });
  assert.equal(index.items['03\\A.xlsx'], it, '大文字小文字の違う位置は前のキーに書く');
  assert.equal(it.convertedAt, T2);
  assert.deepEqual(it.entered, { size: 100, mtime: 1000, md: T1, at: T1 }, 'entered は前の値のまま');
  // 変換: 押せる行
  const r = S.rows([{ rel: '03\\A.xlsx', size: 200, lastModified: 3000, group: 'convert' }], index, ['資料_a.xlsx.md']).convert[0];
  assert.equal(r.enter, 'changed');
  assert.equal(S.markEntered(index, r, Date.parse(T2)), true);
  assert.equal(index.items['03\\A.xlsx'].entered.md, T2);
  // 変換: 押せない行
  const nr = S.rows([{ rel: '03\\B.xlsx', size: 1, lastModified: 1, group: 'convert' }], index, []).convert[0];
  assert.equal(S.markEntered(index, nr, 0), false);
  assert.equal(index.items['03\\B.xlsx'], undefined);
  // そのまま: 項目が無ければ作る
  const ar = S.rows([{ rel: '06\\要件.pdf', size: 9, lastModified: 8, group: 'asis' }], index, []).asis[0];
  S.markEntered(index, ar, Date.parse(T2));
  assert.deepEqual(index.items['06\\要件.pdf'], { kind: 'asis', src: { size: 9, mtime: 8 }, entered: { size: 9, mtime: 8, md: null, at: T2 } });
});

test('_index.json: 壊れた JSON・形が違う・危ないキー・形の違う項目', () => {
  assert.deepEqual(S.parseIndex('{壊れ'), { ok: false });
  assert.deepEqual(S.parseIndex('[]'), { ok: false });
  assert.deepEqual(S.parseIndex('{"version":2,"items":{}}'), { ok: false });
  assert.deepEqual(S.parseIndex('{"version":1}'), { ok: false });
  const text = JSON.stringify({ version: 1, tool: 'qa-box', items: {
    '03\\A.xlsx': { kind: 'convert', md: '資料_A.xlsx.md', src: { size: 1, mtime: 2 }, convertedAt: T1, chars: 3 },
    '03\\悪い.xlsx': { kind: 'convert', md: '..\\..\\x.md' },
    '03\\人の.xlsx': { kind: 'convert', md: 'メモ.md' },
    '06\\a.pdf': { kind: 'asis', entered: { size: 1, mtime: 2, at: T1 } },
    '06\\b.pdf': 'x',
    'toString': { kind: 'asis' }
  } }).replace('{"03', '{"__proto__":{"kind":"asis","polluted":true},"constructor":{"kind":"asis"},"03');
  const r = S.parseIndex(String.fromCharCode(0xFEFF) + text);
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.index.items).sort(), ['03\\A.xlsx', '06\\a.pdf', 'toString']);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(r.index.items), Object.prototype);
  assert.deepEqual(r.index.items['06\\a.pdf'].entered, { size: 1, mtime: 2, md: null, at: T1 });
  // 書いて読み直すと同じ
  assert.deepEqual(S.parseIndex(S.stringify(r.index)).index, r.index);
  assert.match(S.brokenName(new Date(2026, 11, 29, 10, 5, 7)), /^_index\.broken-20261229-100507\.json$/);
});

test('同じ md を指す 2 件目は捨てる・取り戻しは変換する形式の位置だけ', () => {
  const r = S.parseIndex(JSON.stringify({ version: 1, items: {
    'A.xlsx': { kind: 'convert', md: '資料_人のメモ.md' }, 'B.xlsx': { kind: 'convert', md: '資料_人のメモ.MD' }
  } }));
  assert.deepEqual(Object.keys(r.index.items), ['A.xlsx']);
  const index = S.empty();
  const got = S.reclaim(index, [
    { name: '資料_x.pdf.md', head: head('x.pdf', '06\\x.pdf') },
    { name: '資料_y.htm.md', head: head('y.htm', '03\\y.htm') }
  ]);
  assert.deepEqual(got, ['03\\y.htm']);
});
