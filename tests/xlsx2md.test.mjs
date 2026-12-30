// js/xlsx2md.js: Excel → md（AC-11〜AC-15）。xlsx はテストの中で組むダミー
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { makeXlsx, makeZip } from './zip.mjs';

const require = createRequire(import.meta.url);
globalThis.QbUtil = require('../js/util.js');
globalThis.MsgXlsx = require('../vendor/xlsx.js');
const X = require('../js/xlsx2md.js');

const meta = { name: '仕様一覧.xlsx', rel: '03_設計\\仕様一覧.xlsx', mtime: new Date(2026, 11, 20, 18, 2).getTime(), now: new Date(2026, 11, 29, 10, 15) };
const md = (sheets) => X.convert(makeXlsx(sheets), meta);
const cols = (n, f) => Array.from({ length: n }, (_, i) => f(i));
/** 「## シート: name」から次の「## シート:」までの本文 */
const part = (text, name) => {
  const i = text.indexOf('## シート: ' + name + '\n');
  assert.ok(i >= 0, 'シート ' + name + ' が無い');
  const j = text.indexOf('\n## シート: ', i + 1);
  return text.slice(i, j < 0 ? undefined : j);
};

test('先頭の 5 行・非表示のシート・空のシート', async () => {
  const r = await md([
    { name: '画面一覧', rows: [['画面ID', '画面名'], ['G-01', 'ログイン']] },
    { name: '隠し', hidden: true, rows: [['秘密']] },
    { name: '空', rows: [] }
  ]);
  const lines = r.text.split('\n');
  assert.deepEqual(lines.slice(0, 6), [
    '# 資料: 仕様一覧.xlsx',
    '',
    '- 元の場所: 03_設計\\仕様一覧.xlsx',
    '- 元の更新: 2026-12-20 18:02',
    '- 変換: 2026-12-29 10:15',
    '- 形式: Excel（シート 2。非表示のシート 1 は除いた）'
  ]);
  assert.equal(r.sheets, 2);
  assert.equal(r.hiddenSheets, 1);
  assert.ok(!r.text.includes('隠し') && !r.text.includes('秘密'));
  assert.equal(part(r.text, '空').trim(), '## シート: 空\n\n（空）');
  assert.ok(r.text.indexOf('## シート: 画面一覧') < r.text.indexOf('## シート: 空'), 'Excel の並び');
  // 非表示が無いときは「除いた」を書かない
  const r2 = await md([{ name: 'A', rows: [['x']] }]);
  assert.ok(r2.text.includes('- 形式: Excel（シート 1）\n'));
});

test('8 列・40 字は表。前後の空の行・右の空の列は除く', async () => {
  const head = cols(8, (i) => '見出し' + i);
  const body = cols(8, (i) => (i === 7 ? 'あ'.repeat(40) : 'v' + i));
  const r = await md([{ name: 'S', startRow: 3, rows: [head, body, [], ['', '']] }]);
  const p = part(r.text, 'S');
  assert.ok(p.includes('| ' + head.join(' | ') + ' |\n|' + '---|'.repeat(8) + '\n| ' + body.join(' | ') + ' |'), p);
  assert.ok(!p.includes('###'));
  assert.equal(p.split('\n').filter((l) => l.startsWith('|')).length, 3);
});

test('9 列・41 字のセルがあるとブロック。行番号は Excel の行', async () => {
  const r9 = await md([{ name: 'S', rows: [cols(9, (i) => 'h' + i), cols(9, (i) => 'v' + i)] }]);
  const p9 = part(r9.text, 'S');
  assert.ok(p9.includes('### 2行目\n- h0: v0\n- h1: v1'), p9);
  assert.ok(!p9.includes('|'));

  const long = 'い'.repeat(41);
  const r = await md([{ name: 'S', startRow: 4, rows: [['ID', '内容', '状態'], ['ISS-001', long, ''], [], ['ISS-002', '短い', '完了']] }]);
  const p = part(r.text, 'S');
  assert.equal(p.trim(), [
    '## シート: S', '',
    '### 5行目', '- ID: ISS-001', '- 内容: ' + long, '',
    '### 7行目', '- ID: ISS-002', '- 内容: 短い', '- 状態: 完了'
  ].join('\n'), '値が空の列は書かない・空の行は飛ばす');
  // サロゲートペアも 1 字に数える（40 字なら表のまま）
  const r40 = await md([{ name: 'S', rows: [['a'], ['𠮷'.repeat(40)]] }]);
  assert.ok(part(r40.text, 'S').includes('| ' + '𠮷'.repeat(40) + ' |'));
});

test('セルの改行・| ・行頭の # の扱い', async () => {
  const r = await md([{ name: 'T', rows: [['見出し', '値'], ['1行目\n2行目', 'a|b']] }]);
  assert.ok(part(r.text, 'T').includes('| 1行目 2行目 | a\\|b |'));
  const rb = await md([{ name: 'B', rows: [['項目', '値'], ['#見出し風', '- 箇条書き風'], ['1. 番号風', 'x'.repeat(41)]] }]);
  const p = part(rb.text, 'B');
  assert.ok(p.includes('- 項目: 　#見出し風\n- 値: 　- 箇条書き風'), p);
  assert.ok(p.includes('- 項目: 　1. 番号風'), p);
});

test('日付の書式のセルは日付の文字になる', async () => {
  const r = await md([{ name: 'D', rows: [['期限'], [{ date: 46385 }]] }]);
  assert.ok(part(r.text, 'D').includes('| 2026/12/29 |'), r.text);
});

test('見出しが空の列は 列C（表でもブロックでも）', async () => {
  const rt = await md([{ name: 'T', rows: [['A', 'B', '', 'D'], ['1', '2', '3', '4']] }]);
  assert.ok(part(rt.text, 'T').includes('| A | B | 列C | D |'));
  const rb = await md([{ name: 'B', rows: [['A', 'B', ''], ['1', '2', 'x'.repeat(41)]] }]);
  assert.ok(part(rb.text, 'B').includes('- 列C: ' + 'x'.repeat(41)));
});

test('21,000 行は 20,000 行で切れて注記が付く。50 万字を超えると over', async () => {
  const rows = [['番号', '本文']];
  for (let i = 1; i < 21000; i++) rows.push([String(i), 'あ'.repeat(30)]);
  const r = await md([{ name: 'L', rows }, { name: '後', rows: [['x']] }]);
  const p = part(r.text, 'L');
  assert.ok(p.includes('| 19999 |'));
  assert.ok(!p.includes('| 20000 |'), '20,001 行目（番号 20000）は入らない');
  assert.ok(p.trimEnd().endsWith(X.CUT_NOTE));
  assert.ok(r.text.includes('## シート: 後'), '後のシートは続ける');
  assert.equal(r.chars > 500000, true);
  assert.equal(r.over, true);
  const small = await md([{ name: 'S', rows: [['x']] }]);
  assert.equal(small.over, false);
});

test('CFB はパスワード付き、zip でないものは壊れている', async () => {
  const cfb = new Uint8Array([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0, 0, 0, 0]);
  await assert.rejects(X.convert(cfb, meta), { message: 'パスワード付きか古い形式の Excel です' });
  await assert.rejects(X.convert(new TextEncoder().encode('<html>xlsx ではない</html>'), meta), { message: 'ファイルが壊れているか、xlsx ではありません' });
  // zip だが xlsx でない
  const notXlsx = makeZip([{ name: 'word/document.xml', data: Buffer.from('<x/>') }]);
  await assert.rejects(X.convert(notXlsx, meta), { message: 'ファイルが壊れているか、xlsx ではありません' });
});

test('同じシートを 2 回指す xlsx は読まずに「壊れている」', async () => {
  const wb = '<?xml version="1.0"?><workbook xmlns:r="r"><sheets><sheet name="A" sheetId="1" r:id="rId1"/><sheet name="B" sheetId="2" r:id="rId2"/></sheets></workbook>';
  const rels = '<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet1.xml"/></Relationships>';
  const sheet = '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>x</t></is></c></row></sheetData></worksheet>';
  const z = makeZip([
    { name: 'xl/workbook.xml', data: Buffer.from(wb), deflate: true },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(rels) },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheet), deflate: true }
  ]);
  await assert.rejects(X.convert(z, meta), { message: 'ファイルが壊れているか、xlsx ではありません' });
});

test('展開で膨らむ xlsx は md の字数の上限で切り、以降のシートも入れない', async () => {
  const big = 'あ'.repeat(20000);
  const rows = [cols(10, (i) => 'h' + i)];
  for (let r = 0; r < 20; r++) rows.push(cols(10, () => big));
  const r = await md([{ name: 'L', rows }, { name: '後', rows: [['x']] }]);
  assert.ok(r.text.length <= globalThis.QbUtil.OUT_LIMIT + 1000, String(r.text.length));
  assert.ok(r.text.includes(X.CUT_BIG));
  assert.ok(!r.text.includes('## シート: 後'));
});
