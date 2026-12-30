// js/scan.js: 管理フォルダ・探す範囲・形式の分け方（AC-03〜AC-05）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const S = require('../js/scan.js');
const w = (s) => s.replace(/\//g, '\\');

test('管理フォルダ: 00_管理 が 管理 より先。全角の数字・管理2 は選ばない', () => {
  assert.deepEqual(S.pickAdmin(['01_議事録', '管理', '00_管理', '99_アーカイブ']), { name: '00_管理', all: ['00_管理', '管理'] });
  assert.equal(S.pickAdmin(['管理2', '０１_管理', 'x管理']).name, null);
  assert.equal(S.pickAdmin([]).name, null);
  assert.equal(S.pickAdmin(['10_管理', '02_管理']).name, '02_管理');
});

test('探す範囲: _ . ~$ ・直下の 99_アーカイブ・管理の下の notebooklm を除く', () => {
  const A = '00_管理';
  assert.equal(S.excluded(w('_data/x.xlsx'), A), true);
  assert.equal(S.excluded(w('.git/x.html'), A), true);
  assert.equal(S.excluded(w('03_設計/_old/x.xlsx'), A), true);
  assert.equal(S.excluded(w('03_設計/~$仕様.xlsx'), A), true);
  assert.equal(S.excluded(w('03_設計/_メモ.xlsx'), A), true);
  assert.equal(S.excluded(w('99_アーカイブ/x.xlsx'), A), true);
  assert.equal(S.excluded(w('アーカイブ/x.xlsx'), A), true);
  assert.equal(S.excluded(w('03_設計/アーカイブ/x.xlsx'), A), false, '下の段のアーカイブは除外しない');
  assert.equal(S.excluded(w('00_管理/notebooklm/sources/資料_x.md'), A), true);
  assert.equal(S.excluded(w('00_管理/NotebookLM/x.md'), A), true);
  assert.equal(S.excluded(w('00_管理/体制図.xlsx'), A), false, '管理フォルダのほかのファイルは探す');
  assert.equal(S.excluded(w('03_設計/notebooklm/x.md'), A), false, '管理の外の notebooklm は探す');
  assert.equal(S.excluded(w('03_設計/仕様.xlsx'), A), false);
  // 深さの上限
  const deep = Array.from({ length: 33 }, (_, i) => 'd' + i).join('\\') + '\\x.xlsx';
  assert.equal(S.excluded(deep, A), true);
  assert.equal(S.excluded(Array.from({ length: 32 }, (_, i) => 'd' + i).join('\\') + '\\x.xlsx', A), false);
});

test('形式の分け方（大文字の拡張子も）', () => {
  const g = (n) => S.classify(n);
  assert.deepEqual(g('仕様.xlsx'), { group: 'convert', format: 'xlsx' });
  assert.deepEqual(g('仕様.XLSX'), { group: 'convert', format: 'xlsx' });
  assert.deepEqual(g('マクロ.xlsm'), { group: 'convert', format: 'xlsx' });
  assert.deepEqual(g('page.HTM'), { group: 'convert', format: 'html' });
  assert.deepEqual(g('page.html'), { group: 'convert', format: 'html' });
  for (const n of ['a.pdf', 'a.PPTX', 'a.docx', 'a.csv', 'a.txt', 'a.MD']) assert.equal(g(n).group, 'asis', n);
  for (const n of ['a.xls', 'a.png', 'a.zip', 'a', 'a.xlsx.bak', 'a.doc']) assert.equal(g(n).group, 'other', n);
});
