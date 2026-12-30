// js/qaparse.js: 返答の読み取り・種類と状態の語の正規化（仕様 ③ T2・AC-03）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const P = require('../js/qaparse.js');
const fx = (name) => fs.readFileSync(new URL('./fixtures/qa/' + name, import.meta.url), 'utf8');

test('囲み・前置き・後書きつきの返答から 4 件を読む', () => {
  const r = P.read(fx('reply.md'));
  assert.equal(r.bad.length, 0);
  assert.equal(r.ok.length, 4);
  const [a, b, c, d] = r.ok;
  assert.equal(a.isNew, true);
  assert.equal(a.question, '帳票の締め日はいつですか？');
  assert.ok(a.answer.startsWith('毎月 **20 日** 締めです'));
  assert.ok(a.answer.includes('| 締め日 | 20 日 |'));
  assert.deepEqual([a.fields.kind, a.fields.status, a.fields.source, a.fields.reason], ['要件・仕様', '確認済み', '要件定義書_ダミー.pdf', '']);
  assert.deepEqual([b.fields.kind, b.fields.status], ['提供データの理解', '要確認']);
  assert.deepEqual([c.fields.kind, c.fields.status], ['運用・移行', '資料に無い']);
  assert.deepEqual([d.fields.kind, d.fields.status], ['進め方・体制', '回答が怪しい']);
  assert.ok(!r.ok.some((x) => x.warnings.length), '別名は警告なしでそろう');
  // 前置き・後書きはブロックに入らない
  assert.ok(!d.answer.includes('ほかに質問'));
});

test('壊れたもの: 一覧に無い語は未分類・要確認で警告、質問か回答の無いブロックは bad', () => {
  const r = P.read(fx('broken.md'));
  assert.equal(r.ok.length, 1);
  assert.equal(r.ok[0].fields.kind, '未分類');
  assert.equal(r.ok[0].fields.status, '要確認');
  assert.equal(r.ok[0].warnings.length, 2);
  assert.match(r.ok[0].warnings[0], /たぶん決まり/);
  assert.match(r.ok[0].warnings[1], /よく分からない/);
  assert.deepEqual(r.bad.map((b) => [b.line, b.error]), [[9, '「### 回答」がありません'], [15, '「### 質問」がありません']]);
  assert.equal(r.bad[1].label, 'Q-009');
});

test('種類と状態が無いと警告', () => {
  const r = P.read('## 新規\n根拠: a\n### 質問\nq\n### 回答\na');
  assert.equal(r.ok[0].fields.kind, '未分類');
  assert.equal(r.ok[0].fields.status, '要確認');
  assert.deepEqual(r.ok[0].warnings, ['状態が無いので「要確認」にしました', '種類が無いので「未分類」にしました']);
});

test('別名の表のすべてが決まった語になる', () => {
  for (const [k, list] of Object.entries(P.KIND_ALIAS)) {
    for (const a of [k, ...list]) assert.deepEqual(P.normKind(a), { kind: k, ok: true }, a);
  }
  for (const [s, list] of Object.entries(P.STATE_ALIAS)) {
    for (const a of [s, ...list]) assert.deepEqual(P.normState(a), { state: s, ok: true }, a);
  }
  // 決まった語は表にすべてある
  assert.deepEqual(Object.keys(P.KIND_ALIAS), [...P.KINDS, P.OTHER]);
  assert.deepEqual(Object.keys(P.STATE_ALIAS), P.STATES);
});

test('表記ゆれ: 全角・空白・括弧・中黒・含む', () => {
  assert.equal(P.normKind('要件 / 仕様').kind, '要件・仕様');
  assert.equal(P.normKind('【設計・開発】').kind, '設計・開発');
  assert.equal(P.normKind('ﾃｽﾄ').kind, 'テスト');
  assert.equal(P.normState('**確認済み**（資料に明記）').state, '確認済み');
  assert.equal(P.normState('未確定').state, '要確認', '「確定」より「未確定」を先に当てる');
  assert.equal(P.normState('資料にない').state, '資料に無い');
  assert.deepEqual(P.normState(''), { state: '要確認', ok: false, raw: '' });
});

test('番号と照合キー', () => {
  assert.equal(P.normId('Q-12'), 'Q-012');
  assert.equal(P.normId('q12 帳票'), 'Q-012');
  assert.equal(P.normId('Ｑ－１２'), 'Q-012');
  assert.equal(P.normId('Q-1234'), 'Q-1234');
  assert.equal(P.normId('新規'), null);
  assert.equal(P.qkey('帳票の締め日は、いつですか？'), P.qkey('帳票の締め日はいつですか'));
  assert.notEqual(P.qkey('締め日は？'), P.qkey('締めの日は？'));
});

test('囲みの中のコードの囲みは中身に残る', () => {
  const t = '前置き\n```markdown\n## 新規\n種類: 設計\n状態: 確認済み\n### 質問\nq\n### 回答\n```sql\nselect 1;\n```\n後\n```\n後書き';
  const r = P.read(t);
  assert.equal(r.ok.length, 1);
  assert.equal(r.ok[0].answer, '```sql\nselect 1;\n```\n後');
});

test('囲みの中の言語名なしのコードの囲みは、回答に残す', () => {
  const F = '```';
  const blk = ['## 新規', '種類: 設計・開発', '状態: 確認済み', '### 質問', 'SQL は？', '### 回答', '例:', F, 'SELECT 1', F, '以上'];
  // 外側が markdown
  const a = P.read([F + 'markdown', ...blk, F].join('\n'));
  assert.equal(a.ok.length, 1);
  assert.equal(a.ok[0].answer, ['例:', F, 'SELECT 1', F, '以上'].join('\n'));
  // 回答の最後がコード
  const b = P.read([F + 'markdown', ...blk.slice(0, -1), F].join('\n'));
  assert.equal(b.ok[0].answer, ['例:', F, 'SELECT 1', F].join('\n'));
});

test('言語名なしの囲みが 2 つ、間に文があっても、後書き・間の文は捨てて 2 件を読む', () => {
  const F = '```';
  const blk = (q) => ['## 新規', '種類: 設計・開発', '状態: 確認済み', '### 質問', q, '### 回答', '答え'];
  const r = P.read([F, ...blk('q1'), F, 'もう一つ:', F, ...blk('q2'), F, '以上です'].join('\n'));
  assert.deepEqual(r.ok.map((x) => x.question + '|' + x.answer), ['q1|答え', 'q2|答え']);
});
