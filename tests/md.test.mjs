// js/md.js: Markdown の読み取り（旧 qa-box の md.js と同じ結果になること。仕様 ③ T1）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const M = require('../js/md.js');

const SRC = [
  '# 見出し',
  '本文の 1 行目',
  '2 行目',
  '',
  '| 項目 | 値 | 数 |',
  '|:--|--:|:--:|',
  '| a \\| b | **太字** | 12 |',
  '| c | `x` | 3 件 |',
  '',
  '- 一つ目',
  '  - 入れ子',
  '    続きの行',
  '- [x] 済み',
  '- [ ] まだ',
  '',
  '3. 三',
  '4. 四',
  '',
  '> 引用',
  '> 二行目',
  '',
  '```sql',
  'select 1;',
  '```',
  '---',
  '最後'
].join('\n');

test('ブロックの種類と行', () => {
  const b = M.parse(SRC);
  assert.deepEqual(b.map((x) => x.type), ['heading', 'para', 'table', 'list', 'list', 'quote', 'code', 'hr', 'para']);
  assert.deepEqual(b.map((x) => x.line), [1, 2, 5, 10, 16, 19, 22, 25, 26]);
  assert.equal(b[0].level, 1);
  assert.equal(b[1].text, '本文の 1 行目\n2 行目');
});

test('表: 見出し・揃え・セルの | の逃がし', () => {
  const t = M.parse(SRC)[2];
  assert.deepEqual(t.head, ['項目', '値', '数']);
  assert.deepEqual(t.align, ['', 'right', 'center']);
  assert.deepEqual(t.rows, [['a | b', '**太字**', '12'], ['c', '`x`', '3 件']]);
  // 区切りの - が 1 つでは表にしない（旧と同じ）
  assert.equal(M.parse('| a |\n|:-:|\n| b |')[0].type, 'para');
});

test('箇条書き: 入れ子・続きの行・チェック・番号', () => {
  const b = M.parse(SRC);
  const l = b[3].items;
  assert.equal(l.length, 3);
  assert.equal(l[0].children[0].text, '入れ子\n続きの行');
  assert.equal(l[1].check, true);
  assert.equal(l[2].check, false);
  assert.equal(b[4].items[0].ordered, true);
  assert.equal(b[4].items[0].num, 3);
});

test('引用・コード・区切り線', () => {
  const b = M.parse(SRC);
  assert.equal(b[5].text, '引用\n二行目');
  assert.equal(b[6].lang, 'sql');
  assert.equal(b[6].text, 'select 1;');
  // 閉じない囲みは最後まで
  assert.equal(M.parse('```\na\n# b').length, 1);
  assert.equal(M.parse('').length, 0);
  assert.equal(M.parse(null).length, 0);
});

test('見出しの末尾の空白と # を落とし、空白の続く行でも遅くならない', () => {
  assert.equal(M.parse('# 見出し ##  ')[0].text, '見出し');
  assert.equal(M.parse('## C#')[0].text, 'C');
  const t0 = Date.now();
  const b = M.parse('# a' + ' '.repeat(20000) + 'b');
  assert.ok(Date.now() - t0 < 500);
  assert.equal(b[0].text, 'a' + ' '.repeat(20000) + 'b');
});

test('箇条書きの入れ子は 20 段で止める（数千段でも落ちない）', () => {
  const src = Array.from({ length: 3000 }, (_, i) => ' '.repeat(i * 2) + '- x' + i).join('\n');
  let depth = 0, node = M.parse(src)[0].items;
  while (node.length) { depth++; node = node[node.length - 1].children; }
  assert.ok(depth <= 20, 'depth ' + depth);
});
