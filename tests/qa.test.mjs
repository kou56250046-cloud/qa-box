// js/qa.js: 取り込み・手直し・削除・絞り込み・読み込み（仕様 ③ T3）とまとめ・人に聞くこと・聞き直し・Q&A 集（T4）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
globalThis.QbQaParse = require('../js/qaparse.js');
const Q = require('../js/qa.js');
const fx = (name) => fs.readFileSync(new URL('./fixtures/qa/' + name, import.meta.url), 'utf8');
const T = (n) => '2026-12-30T0' + n + ':00:00.000Z';
const block = (head, o) => {
  o = Object.assign({ kind: '設計・開発', status: '確認済み', source: '', reason: '', q: '質問', a: '回答' }, o);
  return `## ${head}\n種類: ${o.kind}\n状態: ${o.status}\n根拠: ${o.source}\n理由: ${o.reason}\n### 質問\n${o.q}\n### 回答\n${o.a}\n`;
};
const load = (text, now) => { const db = Q.empty(); Q.apply(db, Q.plan(db, text, { now }), { now }); return db; };
const ids = (list) => list.map((x) => x.id);

test('取り込み: 連番・項目・関係する ID', () => {
  const db = load(fx('reply.md'), T(1));
  assert.deepEqual(ids(db.items), ['Q-001', 'Q-002', 'Q-003', 'Q-004']);
  assert.equal(db.lastId, 4);
  const a = db.items[0];
  assert.deepEqual([a.kind, a.status, a.source, a.note, a.mergedInto], ['要件・仕様', '確認済み', '要件定義書_ダミー.pdf', '', '']);
  assert.deepEqual(a.refs, ['ISS-012']);
  assert.deepEqual(db.items[1].refs, ['DEC-003']);
  assert.equal(a.createdAt, T(1));
  assert.deepEqual(a.history, [{ at: T(1), field: '取り込み', from: '', to: '新規' }]);
  // 10 件まとめて
  const many = Array.from({ length: 10 }, (_, i) => block('新規', { q: '質問' + i })).join('\n');
  assert.equal(load(many).items[9].id, 'Q-010');
});

test('壊れたもの: bad は取り込まず、読めたものだけ入る', () => {
  const db = Q.empty();
  const pl = Q.plan(db, fx('broken.md'));
  assert.equal(pl.bad.length, 2);
  assert.equal(pl.entries.length, 1);
  assert.equal(pl.entries[0].warnings.length, 2);
  Q.apply(db, pl);
  assert.equal(db.items.length, 1);
  assert.equal(db.items[0].kind, '未分類');
});

test('貼り直し: 手で直した種類・状態は残し、回答は上書きして前の版へ。人のメモは触らない', () => {
  const db = load(fx('reply.md'), T(1));
  assert.ok(Q.edit(db, 'Q-002', 'status', '回答が怪しい', { now: T(2) }));
  assert.ok(Q.edit(db, 'Q-002', 'note', '担当者に聞いた: 10 桁', { now: T(2) }));
  assert.ok(Q.editAnswer(db, 'Q-002', '手で直した回答 REQ-7', { now: T(2) }));
  assert.deepEqual(db.items[1].refs, ['REQ-007'], '回答を直すと拾い直す');
  const pl = Q.plan(db, fx('reask.md'), { now: T(3) });
  assert.equal(pl.entries[0].action, 'update');
  assert.equal(pl.entries[0].matched, 'id');
  assert.ok(pl.entries[0].warnings.includes('手で直した 状態 は残しました'));
  const done = Q.apply(db, pl, { now: T(3) });
  assert.deepEqual(done.updated, ['Q-002']);
  const it = db.items[1];
  assert.equal(it.status, '回答が怪しい');
  assert.equal(it.kind, '提供データの理解');
  assert.equal(it.reason, '', '理由は空欄で消える');
  assert.equal(it.answer, '最新の資料_項目一覧では 10 桁に統一されています。');
  assert.equal(it.prevAnswers[0].answer, '手で直した回答 REQ-7');
  assert.equal(it.note, '担当者に聞いた: 10 桁');
  assert.deepEqual(it.refs, [], '取り込みで拾い直す');
  assert.ok(it.history.some((h) => h.field === '回答' && h.to === '回答を更新'));
  // 同じものをもう一度: 変化なし
  const again = Q.plan(db, fx('reask.md'), { now: T(4) });
  assert.equal(again.entries[0].action, 'same');
});

test('前の版は 3 版まで、新しい順', () => {
  const db = load(block('新規', { a: 'v0' }), T(1));
  for (let i = 1; i <= 4; i++) Q.apply(db, Q.plan(db, block('Q-001', { a: 'v' + i }), { now: T(i + 1) }), { now: T(i + 1) });
  assert.deepEqual(db.items[0].prevAnswers.map((p) => p.answer), ['v3', 'v2', 'v1']);
  assert.equal(db.items[0].answer, 'v4');
});

test('新規として追加・貼った中の重複・同じ番号が 2 回', () => {
  const db = load(block('新規', { q: '締め日は？' }));
  const text = block('新規', { q: '締め日は', a: '別の回答' }) + block('新規', { q: '締め日は？？', a: 'x' }) + block('Q-001', { q: 'A' }) + block('Q-001', { q: 'B' });
  const pl = Q.plan(db, text);
  // 3 つ目は Q-001 に 2 回目に当たるので取り込まない（下見と結果をずらさない）
  assert.deepEqual(pl.entries.map((e) => e.action), ['update', 'dup', 'dup', 'new']);
  assert.equal(pl.entries[0].matched, 'question');
  assert.match(pl.entries[2].warnings[0], /すでに更新する/);
  assert.match(pl.entries[3].warnings[0], /2 回出てきた/);
  const done = Q.apply(db, pl, { asNew: [0] });
  assert.deepEqual(done.added, ['Q-002', 'Q-003']);
  assert.equal(db.items[0].question, '締め日は？');
});

test('番号つきは質問が違っても更新する', () => {
  const db = load(block('新規', { q: '締め日は？' }));
  Q.apply(db, Q.plan(db, block('Q-001', { q: 'A' })));
  assert.equal(db.items[0].question, 'A');
});

test('1 回の貼り付けで同じ項目に 2 回当たると、2 つ目は dup（番号と質問のどちらの順でも）', () => {
  const db = load(block('新規', { q: 'A', a: 'a0' }));
  for (const text of [block('Q-001', { q: "A'", a: 'a1' }) + block('新規', { q: 'A', a: 'a2' }), block('新規', { q: 'A', a: 'a2' }) + block('Q-001', { q: "A'", a: 'a1' })]) {
    const pl = Q.plan(db, text);
    assert.deepEqual(pl.entries.map((e) => e.action), ['update', 'dup']);
    assert.equal(pl.entries[1].id, 'Q-001');
  }
});

test('qa.json の番号が __proto__ でも重複を見つけ、remove は最初の一致を消す', () => {
  const it = (q) => ({ id: '__proto__', kind: '設計・開発', status: '確認済み', question: q, answer: '' });
  assert.throws(() => Q.fromJson(JSON.stringify({ app: 'qa-box', kind: 'qa', version: 3, items: [it('a'), it('b')] })), /2 回あります/);
  const db = Q.fromJson(JSON.stringify({ app: 'qa-box', kind: 'qa', version: 3, items: [{ id: 'Q-001', question: 'a' }] })).db;
  db.items.push(Object.assign({}, db.items[0], { question: 'b' }));
  Q.remove(db, 'Q-001');
  assert.equal(db.items[0].question, 'b');
});

test('重複の新規を 2 回貼ると 2 回目は dup', () => {
  const db = load(block('新規', { q: 'q1' }));
  const pl = Q.plan(db, block('新規', { q: 'q1' }));
  assert.equal(pl.entries[0].action, 'dup');
  assert.deepEqual(Q.apply(db, pl).skipped, ['Q-001']);
});

test('番号は使い直さない: 一番大きい番号を消してから足すと次の番号。消した番号への ## Q-xxx は新規', () => {
  const db = load(block('新規', { q: 'a' }) + block('新規', { q: 'b' }));
  assert.ok(Q.remove(db, 'Q-002'));
  const pl = Q.plan(db, block('Q-002', { q: 'c' }));
  assert.equal(pl.entries[0].action, 'new');
  assert.equal(pl.entries[0].id, 'Q-003');
  assert.deepEqual(pl.entries[0].warnings, ['Q-002 は無いので Q-003 として追加します']);
  assert.deepEqual(Q.apply(db, pl).added, ['Q-003']);
  assert.equal(Q.nextId(db), 'Q-004');
});

test('言い換えに当たると、その項目を更新して警告', () => {
  const db = load(block('新規', { q: '代表' }) + block('新規', { q: '言い換え', a: 'x' }));
  db.items[1].mergedInto = 'Q-001';
  const pl = Q.plan(db, block('新規', { q: '言い換え', a: 'y' }));
  assert.equal(pl.entries[0].action, 'update');
  assert.equal(pl.entries[0].id, 'Q-002');
  assert.ok(pl.entries[0].warnings.includes('Q-002 は Q-001 の言い換えです'));
});

test('関係する ID の拾い方', () => {
  assert.deepEqual(Q.refsOf('ISS-12 と B-ISS-1、ＤＥＣ－３、TOP5、REQ-0012 と ISS-012'), ['ISS-012', 'B-ISS-001', 'DEC-003', 'TOP-005', 'REQ-012']);
  assert.deepEqual(Q.refsOf('MISSION-1 xISS-1 ISS-DEC-2 iss-3'), ['DEC-002']);
  assert.deepEqual(Q.refsOf('質問 ISS-1', '回答 ISS-001 DEC-1'), ['ISS-001', 'DEC-001']);
});

test('絞り込み: 状態・ID・検索（全角半角・大小・複数語・言い換え）', () => {
  const db = load(fx('reply.md'));
  Q.apply(db, Q.plan(db, block('新規', { q: 'ＡＢＣ の締めの日付は？', a: 'ISS-12 参照', status: '要確認' })));
  db.items[4].mergedInto = 'Q-001';
  assert.deepEqual(ids(Q.filter(db, {})), ['Q-001', 'Q-002', 'Q-003', 'Q-004'], '言い換えは出さない');
  assert.deepEqual(ids(Q.filter(db, { status: '要確認' })), ['Q-002']);
  assert.deepEqual(ids(Q.filter(db, { ref: 'iss-12' })), ['Q-001']);
  assert.deepEqual(ids(Q.filter(db, { ref: 'DEC-003' })), ['Q-002']);
  assert.deepEqual(ids(Q.filter(db, { text: 'abc 締め' })), ['Q-001'], '言い換えの質問で代表が当たる');
  assert.deepEqual(ids(Q.filter(db, { text: '顧客コード 桁' })), ['Q-002']);
  assert.deepEqual(ids(Q.filter(db, { text: '顧客コード 無い語' })), []);
  assert.deepEqual(ids(Q.filter(db, { text: '体制図' })), ['Q-004'], '根拠も探す');
  const kinds = Q.byKind(Q.filter(db, {}));
  assert.deepEqual(kinds.map((k) => k.kind), ['提供データの理解', '要件・仕様', '運用・移行', '進め方・体制']);
  assert.equal(kinds[0].counts['要確認'], 1);
});

test('手直し: 種類・状態の語をそろえ、印を付ける。人のメモには印を付けない。履歴は 200 まで', () => {
  const db = load(block('新規'));
  assert.ok(Q.edit(db, 'Q-001', 'kind', 'テスト'));
  assert.equal(Q.edit(db, 'Q-001', 'kind', 'テスト'), false);
  assert.ok(Q.edit(db, 'Q-001', 'note', 'メモ'));
  assert.equal(Q.edit(db, 'Q-001', 'question', 'x'), false, '質問は直せない');
  assert.deepEqual(db.items[0].edited, { kind: true });
  for (let i = 0; i < 210; i++) Q.edit(db, 'Q-001', 'note', 'n' + i);
  assert.equal(db.items[0].history.length, 200);
  assert.equal(db.items[0].history[199].to, 'n209');
});

test('代表を消すと言い換えは単独に戻り、履歴に残る', () => {
  const db = load(block('新規', { q: 'a' }) + block('新規', { q: 'b' }) + block('新規', { q: 'c' }));
  db.items[1].mergedInto = 'Q-001';
  db.items[2].mergedInto = 'Q-001';
  assert.ok(Q.remove(db, 'Q-001'));
  assert.equal(Q.remove(db, 'Q-001'), false);
  assert.deepEqual(db.items.map((x) => x.mergedInto), ['', '']);
  assert.deepEqual(db.items[0].history.at(-1).to, '（代表の削除でまとめが外れた）');
  assert.equal(db.lastId, 3);
});

test('指示文: 種類・状態・規則を含む', () => {
  for (const k of [...globalThis.QbQaParse.KINDS, '未分類']) assert.ok(Q.PROMPT.includes(k), k);
  for (const s of globalThis.QbQaParse.STATES) assert.ok(Q.PROMPT.includes('- ' + s + ': '), s);
  assert.ok(Q.PROMPT.includes('資料に無いことを事実のように書いてはいけません'));
  assert.ok(Q.PROMPT.includes('「##」と「###」は使わない'));
  // 指示文の形の例を読ませると 1 件の新規になる（形が parse と合っている）
  const ex = Q.PROMPT.split('```markdown\n')[1].split('\n```')[0];
  assert.equal(globalThis.QbQaParse.read(ex).ok.length, 1);
});

test('保存の形の往復', () => {
  const db = load(fx('reply.md'));
  db.items[1].mergedInto = 'Q-001';
  Q.edit(db, 'Q-003', 'status', '確認済み');
  const r = Q.fromJson(Q.toJson(db, { now: T(5) }));
  assert.deepEqual(r.fixes, []);
  assert.equal(r.db.savedAt, T(5));
  assert.deepEqual(r.db.items, db.items);
  assert.equal(r.db.lastId, 4);
});

test('読み込み: 止める条件', () => {
  const ok = JSON.parse(Q.toJson(load(block('新規'))));
  const bad = (o, re) => assert.throws(() => Q.fromJson(typeof o === 'string' ? o : JSON.stringify(o)), re);
  bad('{壊れた', /JSON として読めません/);
  bad(Object.assign({}, ok, { app: 'x' }), /Q&A のファイルではありません/);
  bad(Object.assign({}, ok, { kind: 'convert' }), /Q&A のファイルではありません/);
  bad(Object.assign({}, ok, { items: {} }), /Q&A のファイルではありません/);
  bad(Object.assign({}, ok, { version: 2 }), /古い版のファイルです（version 2）/);
  bad(Object.assign({}, ok, { version: 4 }), /新しい版のファイルです（version 4）/);
  bad(Object.assign({}, ok, { items: [ok.items[0], ok.items[0]] }), /Q-001 が 2 回あります/);
  bad(Object.assign({}, ok, { items: [{ id: 'Q-001' }] }), /1 件目の形が違います/);
  // 旧 qa-box の書き出し（version 2・kind なし）
  bad({ app: 'qa-box', version: 2, items: [] }, /Q&A のファイルではありません/);
});

test('読み込み: 直すもの（語・まとめ・文字列でない値）と __proto__', () => {
  const ok = JSON.parse(Q.toJson(load(block('新規', { q: 'a' }) + block('新規', { q: 'b' }) + block('新規', { q: 'c' }) + block('新規', { q: 'd' }))));
  ok.items[0].status = 'たぶん';
  ok.items[0].kind = '要件';
  ok.items[1].mergedInto = 'Q-099';
  ok.items[2].mergedInto = 'Q-003';
  ok.items[3].mergedInto = 'Q-002';
  ok.items[3].note = 12;
  const text = JSON.stringify(ok).replace('"id":"Q-001"', '"__proto__":{"x":1},"id":"Q-001"').replace('"lastId":4', '"lastId":9');
  const r = Q.fromJson(text);
  assert.deepEqual(r.fixes.map((f) => f.id + ' ' + f.what), [
    'Q-001 種類「要件」を「要件・仕様」にしました',
    'Q-001 状態「たぶん」を「要確認」にしました',
    'Q-004 人のメモが文字列でないので空にしました',
    'Q-002 まとめ先「Q-099」が無いので、まとめを外しました',
    'Q-003 まとめ先「Q-003」が自分ので、まとめを外しました'
  ]);
  // Q-004 → Q-002 は、Q-002 のまとめを外した後なので 1 段として残る
  assert.equal(r.db.items[3].mergedInto, 'Q-002');
  assert.equal(r.db.lastId, 9);
  assert.equal(Object.getPrototypeOf(r.db.items[0]), Object.prototype);
  assert.ok(!Object.prototype.hasOwnProperty.call(r.db.items[0], '__proto__'));
});

// ---------- T4 ----------
const six = () => load(Array.from({ length: 6 }, (_, i) => block('新規', { q: '質問' + (i + 1), a: '回答' + (i + 1) })).join('\n'));
const strip = (db) => db.items.map((x) => { const o = Object.assign({}, x); delete o.history; delete o.updatedAt; return o; });

test('まとめの依頼文: 1 通 3,000 字以内・全番号・（k / N）・待たせる文', () => {
  const db = load(Array.from({ length: 80 }, (_, i) => block('新規', { q: '長めの質問の文 '.repeat(5) + i })).join('\n'));
  db.items[3].mergedInto = 'Q-001';
  const r = Q.mergeRequest(db);
  assert.equal(r.count, 79);
  assert.ok(r.parts.length >= 2);
  const n = r.parts.length;
  r.parts.forEach((p, i) => {
    assert.ok(p.length <= 3000, 'part ' + i + ' ' + p.length);
    assert.ok(p.includes('（' + (i + 1) + ' / ' + n + '）'));
  });
  assert.ok(r.parts[0].includes(n + ' 通目を受け取るまでは「受け取りました（k / ' + n + '）」'));
  const all = r.parts.join('\n');
  const got = all.match(/^Q-\d+ /gm).map((s) => s.trim());
  assert.equal(got.length, 79);
  assert.ok(!got.includes('Q-004'), 'まとめた質問は入れない');
  // 1 通なら待たせる文は無い
  const one = Q.mergeRequest(six());
  assert.equal(one.parts.length, 1);
  assert.ok(!one.parts[0].includes('通目を受け取るまで'));
  assert.ok(one.parts[0].includes('Q-006 [設計・開発] 質問6'));
  assert.deepEqual(Q.mergeRequest(load(block('新規'))).parts, []);
});

test('まとめの返答の読み取り', () => {
  const r = Q.readGroups(fx('merge.md') + '\n代表: 新規 / まとめる: Q-1\n代表：Ｑ－２｜まとめる：q3、Q-4 Q-4\n代表: Q-1 / まとめる: Q-2, あ');
  assert.deepEqual(r.groups.map((g) => [g.line, g.rep, g.members]), [[4, 'Q-001', ['Q-005']], [5, 'Q-002', ['Q-006', 'Q-099']], [9, 'Q-002', ['Q-003', 'Q-004']]]);
  assert.deepEqual(r.bad.map((b) => [b.line, b.error]), [[8, '代表の番号が読めません'], [10, '番号として読めません: あ']]);
});

test('まとめの下見: 無い番号・代表がまとめる側・空の組は ok=false', () => {
  const db = six();
  const pl = Q.planMerge(db, Q.readGroups(fx('merge.md')).groups, [true, true]);
  assert.deepEqual(pl.map((p) => [p.rep, p.members, p.ok, p.checked]), [['Q-001', ['Q-005'], true, true], ['Q-002', ['Q-006'], false, false]]);
  assert.match(pl[1].warnings[0], /無い番号があります: Q-099/);
  const g2 = [{ rep: 'Q-001', members: ['Q-001', 'Q-002'] }, { rep: 'Q-003', members: [] }];
  assert.deepEqual(Q.planMerge(db, g2, [true, true]).map((p) => p.ok), [false, false]);
});

test('まとめの下見: 2 段にならない・前の組をチェックしたときだけ外す・付け替え', () => {
  const db = six();
  const groups = [{ rep: 'Q-001', members: ['Q-003'] }, { rep: 'Q-003', members: ['Q-005'] }];
  let pl = Q.planMerge(db, groups, [true, true]);
  assert.deepEqual(pl.map((p) => [p.rep, p.members, p.ok]), [['Q-001', ['Q-003'], true], ['Q-001', ['Q-005'], true]]);
  assert.match(pl[1].warnings[0], /代表を Q-001 にそろえました/);
  assert.equal(Q.applyMerge(db, pl), 2);
  assert.deepEqual(db.items.map((x) => x.mergedInto), ['', '', 'Q-001', '', 'Q-001', '']);

  const db2 = six();
  const dup = [{ rep: 'Q-001', members: ['Q-002'] }, { rep: 'Q-003', members: ['Q-002', 'Q-004'] }];
  pl = Q.planMerge(db2, dup, [true, true]);
  assert.deepEqual(pl[1].members, ['Q-004']);
  assert.match(pl[1].warnings[0], /Q-002 は前の組でまとめるので/);
  pl = Q.planMerge(db2, dup, [false, true]);
  assert.deepEqual(pl[1].members, ['Q-002', 'Q-004'], '前の組をチェックしなければ残る');

  const db3 = six();
  db3.items[1].mergedInto = 'Q-006';
  pl = Q.planMerge(db3, [{ rep: 'Q-001', members: ['Q-002'] }], [true]);
  assert.match(pl[0].warnings[0], /Q-002 は Q-006 の言い換えです。Q-001 へ付け替えます/);
  Q.applyMerge(db3, pl);
  assert.equal(db3.items[1].mergedInto, 'Q-001');
  pl = Q.planMerge(db3, [{ rep: 'Q-001', members: ['Q-002'] }], [true]);
  assert.equal(pl[0].ok, false, 'すでに同じ代表の言い換えなら外れて空');
});

test('代表をまとめると言い換えが付け替わる。まとめて外すと元に戻る', () => {
  const db = six();
  const before = strip(db);
  Q.applyMerge(db, Q.planMerge(db, [{ rep: 'Q-003', members: ['Q-004', 'Q-005'] }], [true]));
  Q.applyMerge(db, Q.planMerge(db, [{ rep: 'Q-001', members: ['Q-003'] }], [true]));
  assert.deepEqual(db.items.map((x) => x.mergedInto), ['', '', 'Q-001', 'Q-001', 'Q-001', '']);
  assert.deepEqual(Q.aliasesOf(db, 'Q-001').map((x) => x.id), ['Q-003', 'Q-004', 'Q-005']);
  assert.deepEqual(Q.filter(db, {}).map((x) => x.id), ['Q-001', 'Q-002', 'Q-006']);
  for (const id of ['Q-003', 'Q-004', 'Q-005']) assert.ok(Q.unmerge(db, id));
  assert.equal(Q.unmerge(db, 'Q-003'), false);
  assert.deepEqual(strip(db), before);
  assert.ok(db.items[3].history.some((h) => h.field === 'まとめ' && h.from === 'Q-003' && h.to === 'Q-001'));
});

test('人に聞くこと: まとめた質問を除き、種類の順に', () => {
  const db = load(fx('reply.md'));
  Q.apply(db, Q.plan(db, block('新規', { kind: '案件の理解', status: '資料に無い', q: '案件の\n目的は？', reason: '' }) + block('新規', { status: '要確認', q: 'まとめた' })));
  db.items[5].mergedInto = 'Q-001';
  assert.deepEqual(Q.askList(db).map((x) => x.id), ['Q-002', 'Q-003', 'Q-005']);
  assert.equal(Q.askText(db), [
    '人に聞くこと（3 件）', '',
    '### 案件の理解', '- Q-005 案件の 目的は？', '',
    '### 提供データの理解', '- Q-002 顧客コードの桁数は？（資料どうしで桁数が食い違う）', '',
    '### 運用・移行', '- Q-003 夜間バッチの再実行は誰がしますか？（資料に書かれていない）', ''
  ].join('\n'));
  assert.equal(Q.askText(six()), '');
});

test('聞き直し: 回答が怪しいものだけ・3,000 字で分ける・1 件で超えると単独で警告・返答で更新', () => {
  const db = load(Array.from({ length: 30 }, (_, i) => block('新規', { status: '推測', q: '少し長い質問 '.repeat(15) + i, reason: '推し量った' })).join('\n') + block('新規', { status: '確認済み', q: '確定' }));
  db.items[0].mergedInto = 'Q-002';
  const list = Q.reaskList(db);
  assert.equal(list.length, 29);
  const r = Q.reaskManyText(list);
  assert.ok(r.parts.length >= 2);
  r.parts.forEach((p) => assert.ok(p.length <= 3000));
  assert.equal(r.parts.join('\n').match(/^## Q-\d+$/gm).length, 29);
  assert.deepEqual(r.warnings, []);
  const big = Q.reaskManyText([Object.assign({}, list[0], { question: 'x'.repeat(3100) }), list[1]]);
  assert.equal(big.parts.length, 2);
  assert.match(big.warnings[0], /1 件で 3000 字を超えています/);
  // 1 件の聞き直しの文に、答えたつもりの返答を付けて貼ると、その番号の更新になる
  const one = Q.reaskText(db.items[1]);
  assert.ok(one.includes('## Q-002\n### 質問\n'));
  const reply = block('Q-002', { status: '確認済み', q: db.items[1].question, a: '答え直し' });
  const pl = Q.plan(db, reply);
  assert.deepEqual([pl.entries[0].action, pl.entries[0].id], ['update', 'Q-002']);
});

test('前の版との差分', () => {
  assert.deepEqual(Q.diffLines('a\nb\nc', 'a\nc\nd'), [{ op: 'same', text: 'a' }, { op: 'del', text: 'b' }, { op: 'same', text: 'c' }, { op: 'add', text: 'd' }]);
});

test('Q&A 集: 種類の順・言い換えを代表の中に・見出しを下げる', () => {
  const db = load(fx('reply.md'), T(1));
  Q.apply(db, Q.plan(db, block('新規', { kind: '要件・仕様', status: '要確認', q: '締めの日付は？', a: '# 大見出し\n## 中\n#### 小' })));
  Q.editAnswer(db, 'Q-001', '## 回答の見出し\n本文');
  Q.edit(db, 'Q-001', 'note', '人が確かめた');
  db.items[4].mergedInto = 'Q-001';
  const md = Q.exportMd(db, { now: T(2) });
  const heads = md.split('\n').filter((l) => /^#{1,3} /.test(l));
  assert.deepEqual(heads, ['# Q&A 集', '## 提供データの理解', '### Q-002 顧客コードの桁数は？', '## 要件・仕様', '### Q-001 帳票の締め日はいつですか？', '## 運用・移行', '### Q-003 夜間バッチの再実行は誰がしますか？', '## 進め方・体制', '### Q-004 仕様の承認者は誰ですか？']);
  assert.ok(md.includes('- 件数: 4 件（言い換え 1 件は代表の中）'));
  assert.ok(md.includes('- 状態: 確認済み 1・要確認 1・回答が怪しい 1・資料に無い 1'));
  assert.ok(md.includes('**回答**\n\n#### 回答の見出し\n本文'), '回答の ## は #### に下げる');
  assert.ok(md.includes('**人のメモ**\n\n人が確かめた'));
  assert.ok(md.includes('- 言い換え: Q-005'));
  assert.ok(md.includes('#### 言い換え Q-005（要確認）締めの日付は？'));
  assert.ok(md.includes('##### 大見出し\n##### 中\n##### 小'), '言い換えの回答は ##### 以下に');
  // コードの囲みの中の # は下げない。深い見出しはそのまま
  assert.equal(Q.demote('# a\n```\n# code\n```\n###### b', 4), '#### a\n```\n# code\n```\n###### b');
  assert.ok(md.includes('- 関係: DEC-003'));
  assert.match(Q.exportName(T(2)), /^Q&A集_\d{8}\.md$/);
  assert.equal(Q.exportMd(Q.empty()).split('\n').filter((l) => l.startsWith('## ')).length, 0);
});
