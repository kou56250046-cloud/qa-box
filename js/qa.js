/*
 * Q&A のデータ（qa.json）の操作。DOM を使わない（Node のテストからも読む）。
 * 取り込み（plan / apply / mergeInto）・前の版・履歴は旧 qa-box（bunsekiya-manage/qa-box/src/js/model.js）の写し。
 * 項目は 種類・状態・根拠・理由・人のメモ・関係する ID・まとめ（mergedInto）。表の行ごとの状態・案件・担当・期限は持たない。
 * 仕様: .claude/specs/qa-box-qa/
 */
(function (g) {
  'use strict';
  var P = function () { return g.QbQaParse; };

  var VERSION = 3;
  var PREV_MAX = 3, HIST_MAX = 200;
  var INPUT_MAX = 3000;                 // NotebookLM の入力欄に 1 回で貼る字数（上限は 3000〜4000 字。安全側の下限）
  var PASTE_MAX = 1000000;              // 貼る欄（字数）
  var QA_MAX = 20 * 1024 * 1024;        // qa.json の大きさ
  var ASK_STATES = ['要確認', '資料に無い'];
  var REASK_STATE = '回答が怪しい';
  // 取り込みで入る項目（手で直したら貼り直しでは上書きしない）
  var BLOCK_FIELDS = ['kind', 'status', 'source', 'reason'];
  // 画面で直す項目（回答は editAnswer）
  var EDIT_FIELDS = ['kind', 'status', 'source', 'reason', 'note'];
  var LABEL = { kind: '種類', status: '状態', source: '根拠', reason: '理由', note: '人のメモ', question: '質問', answer: '回答', mergedInto: 'まとめ' };
  var STATE_NOTE = {
    '確認済み': '資料に明記されている。または人が確かめた',
    '要確認': '資料に案はあるが決まっていない、または資料どうしが食い違う',
    '回答が怪しい': '資料の別の箇所や一般論から推し量った回答。または人が読んで怪しいと思った',
    '資料に無い': '資料に書かれていない'
  };
  var KIND_NOTE = {
    '案件の理解': '案件の目的・背景・範囲・関係者・スケジュール',
    '業務の理解': '顧客の業務の流れ・用語・ルール',
    '提供データの理解': '受け取るデータ・ファイルの中身・項目の意味・件数・品質',
    '要件・仕様': '何を作るか・何ができればよいか・画面や帳票の仕様',
    '設計・開発': '作り方・データの設計・処理の方式・使う技術',
    'テスト': '確かめ方・テストのデータ・合格の基準',
    '運用・移行': '本番の動かし方・引き継ぎ・切り替え・保守',
    '進め方・体制': '会議・役割・承認の流れ・連絡の経路・進捗'
  };

  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function nowIso(now) { return (now != null ? new Date(now) : new Date()).toISOString(); }
  function idNum(id) { var m = /^Q-(\d+)$/.exec(String(id || '')); return m ? +m[1] : 0; }

  function empty() { return { app: 'qa-box', kind: 'qa', version: VERSION, savedAt: '', lastId: 0, items: [] }; }

  function find(db, id) {
    for (var i = 0; i < db.items.length; i++) if (db.items[i].id === id) return db.items[i];
    return null;
  }

  /** 次の番号。消した番号も使い直さない（lastId）。taken はこの計画の中で先に付けた番号 */
  function nextId(db, taken) {
    var max = db.lastId || 0;
    db.items.forEach(function (it) { max = Math.max(max, idNum(it.id)); });
    (taken || []).forEach(function (id) { max = Math.max(max, idNum(id)); });
    return 'Q-' + P().pad3(max + 1);
  }

  // ---------- 関係する ID ----------
  var REF_RE = /(^|[^A-Za-z0-9])(?:([A-Z0-9]{1,6})-)?(ISS|DEC|TOP|REQ)-?(\d{1,5})(?![0-9])/g;
  var REF_KINDS = { ISS: 1, DEC: 1, TOP: 1, REQ: 1 };
  /** 文の中の ISS-・DEC-・TOP-・REQ- を拾い、ISS-012・B-ISS-001 の形にそろえる（出現順・重複なし） */
  function refsOf() {
    var out = [], seen = {};
    for (var a = 0; a < arguments.length; a++) {
      var t = String(arguments[a] == null ? '' : arguments[a]).normalize('NFKC');
      var m;
      REF_RE.lastIndex = 0;
      while ((m = REF_RE.exec(t))) {
        var pre = m[2] && !REF_KINDS[m[2]] ? m[2] + '-' : '';
        var id = pre + m[3] + '-' + P().pad3(+m[4]);
        if (!has(seen, id)) { seen[id] = 1; out.push(id); }
      }
    }
    return out;
  }
  function setRefs(it) { it.refs = refsOf(it.question, it.answer); }

  // ---------- 履歴・前の版 ----------
  function pushHist(item, at, field, from, to) {
    item.history.push({ at: at, field: field, from: from == null ? '' : String(from), to: to == null ? '' : String(to) });
    if (item.history.length > HIST_MAX) item.history.splice(0, item.history.length - HIST_MAX);
  }
  // 回答を書き換える直前に、今の回答を前の版として退避する（新しい順に PREV_MAX 版まで）
  function pushPrev(item, at) {
    item.prevAnswers.unshift({ at: item.updatedAt || '', replacedAt: at, answer: item.answer });
    if (item.prevAnswers.length > PREV_MAX) item.prevAnswers.length = PREV_MAX;
  }

  function newItem(id, b, at) {
    var f = b.fields;
    var it = {
      id: id, kind: f.kind, status: f.status, source: f.source || '', reason: f.reason || '',
      question: b.question, answer: b.answer, note: '', refs: [], mergedInto: '',
      edited: {}, history: [{ at: at, field: '取り込み', from: '', to: '新規' }], prevAnswers: [],
      createdAt: at, updatedAt: at
    };
    setRefs(it);
    return it;
  }

  // 既存の項目にブロックを重ねる（item を書き換える）。戻り値 { warnings, changed }
  function mergeInto(item, b, at) {
    var warnings = [], kept = [], changed = 0;
    var hist = function (field, from, to) { changed++; pushHist(item, at, field, from, to); };
    BLOCK_FIELDS.forEach(function (k) {
      // 空欄は「分からない」なので前の値を残す。理由だけは空欄で消す（確認済みになったとき）
      if (!has(b.fields, k) || (b.fields[k] === '' && k !== 'reason')) return;
      var v = b.fields[k];
      if (item[k] === v) return;
      if (item.edited[k]) { kept.push(LABEL[k]); return; }
      hist(LABEL[k], item[k], v);
      item[k] = v;
    });
    if (kept.length) warnings.push('手で直した ' + kept.join('・') + ' は残しました');
    // 句読点・空白・全角半角だけの違いは同じ質問とみなし、元の文を残す
    if (P().qkey(item.question) !== P().qkey(b.question)) {
      warnings.push('質問文が前と違います。別の質問なら「新規として追加」にしてください');
      hist(LABEL.question, item.question, b.question);
      item.question = b.question;
    }
    // 回答は手で直していても上書きする（前の版に残る）
    if (item.answer !== b.answer) {
      pushPrev(item, at);
      hist(LABEL.answer, '', '回答を更新');
      item.answer = b.answer;
    }
    if (changed) { setRefs(item); item.updatedAt = at; }
    return { warnings: warnings, changed: changed };
  }

  /**
   * 取り込みの計画。db は変えない。
   * entries[i] = { block, action, id, warnings, question?, matched? }
   *   action: new（新しく足す）／update（既存を更新）／dup（同じ質問・同じ中身。取り込まない）／same（番号指定で中身が同じ。取り込まない）
   */
  function plan(db, text, opt) {
    opt = opt || {};
    var res = P().read(text);
    var at = nowIso(opt.now);
    var taken = [], seen = {}, seenQ = {}, byQ = {}, hit = {};
    // まとめた項目も含めて引く
    db.items.forEach(function (it) { var k = P().qkey(it.question); if (!has(byQ, k)) byQ[k] = it.id; });
    var entries = res.ok.map(function (b) {
      var warnings = b.warnings.slice();
      var qk = P().qkey(b.question);
      if (has(seenQ, qk)) {
        warnings.push('同じ質問が貼った中に 2 回出てきたので、2 つ目は取り込みません（1 つ目: ' + seenQ[qk] + '）');
        return { block: b, action: 'dup', id: seenQ[qk], warnings: warnings, matched: 'paste' };
      }
      var id = b.id;
      if (id && has(seen, id)) { warnings.push(id + ' が貼った中で 2 回出てきたので、2 つ目は新しい番号にしました'); id = null; }
      if (id) seen[id] = 1;
      var cur = id ? find(db, id) : null;
      var matched = cur ? 'id' : null;
      if (!cur && has(byQ, qk)) { cur = find(db, byQ[qk]); matched = 'question'; }
      // 同じ項目に 2 回当たったら、2 つ目は取り込まない（下見は元の項目を基準にしているので、続けて重ねると結果がずれる）
      if (cur && has(hit, cur.id)) {
        warnings.push(cur.id + ' はこの貼り付けの中ですでに更新するので、2 つ目は取り込みません。別の質問なら「新規として追加」にしてください');
        return { block: b, action: 'dup', id: cur.id, warnings: warnings, question: cur.question, matched: 'paste' };
      }
      if (cur) {
        hit[cur.id] = 1;
        seenQ[qk] = cur.id;
        var alias = cur.mergedInto ? cur.id + ' は ' + cur.mergedInto + ' の言い換えです' : '';
        var r = mergeInto(clone(cur), b, at);
        if (!r.changed) {
          var w = matched === 'question' ? [cur.id + ' と同じ質問・同じ回答です'] : [];
          if (alias) w.push(alias);
          return { block: b, action: matched === 'question' ? 'dup' : 'same', id: cur.id, warnings: w, question: cur.question, matched: matched };
        }
        if (matched === 'question') warnings.unshift((id ? id + ' は無いので、' : '') + '同じ質問の ' + cur.id + ' を更新します');
        if (alias) warnings.push(alias);
        warnings.push.apply(warnings, r.warnings);
        return { block: b, action: 'update', id: cur.id, warnings: warnings, question: cur.question, matched: matched };
      }
      var nid = nextId(db, taken);
      // 番号つきでもその番号が無い（消した）ときは、新しい番号にする（番号を使い直さない）
      if (id) warnings.push(id + ' は無いので ' + nid + ' として追加します');
      taken.push(nid);
      seenQ[qk] = nid;
      return { block: b, action: 'new', id: nid, warnings: warnings };
    });
    return { entries: entries, bad: res.bad };
  }

  /** 計画を db に反映する。opt.asNew は「新規として追加」に切り替えた entries の番号（update と dup で有効） */
  function apply(db, pl, opt) {
    opt = opt || {};
    var at = nowIso(opt.now);
    var asNew = {};
    (opt.asNew || []).forEach(function (i) { asNew[i] = 1; });
    var done = { added: [], updated: [], skipped: [] };
    pl.entries.forEach(function (e, i) {
      var toNew = asNew[i] && (e.action === 'update' || e.action === 'dup');
      if (e.action === 'same' || (e.action === 'dup' && !toNew)) { done.skipped.push(e.id); return; }
      var cur = e.action === 'update' && !toNew ? find(db, e.id) : null;
      if (cur) {
        if (mergeInto(cur, e.block, at).changed) done.updated.push(cur.id);
        else done.skipped.push(cur.id);
        return;
      }
      var id = e.action === 'new' && !find(db, e.id) && idNum(e.id) > (db.lastId || 0) ? e.id : nextId(db);
      db.items.push(newItem(id, e.block, at));
      db.lastId = Math.max(db.lastId || 0, idNum(id));
      done.added.push(id);
    });
    return done;
  }

  // ---------- 画面での手直し ----------
  /** 種類・状態・根拠・理由・人のメモを直す。変わったら true */
  function edit(db, id, field, value, opt) {
    var it = find(db, id);
    if (!it || EDIT_FIELDS.indexOf(field) < 0) return false;
    var v = String(value == null ? '' : value);
    if (field === 'status') v = P().normState(v).state;
    if (field === 'kind') v = P().normKind(v).kind;
    if (it[field] === v) return false;
    var at = nowIso(opt && opt.now);
    pushHist(it, at, LABEL[field], it[field], v);
    it[field] = v;
    if (BLOCK_FIELDS.indexOf(field) >= 0) it.edited[field] = true;
    it.updatedAt = at;
    return true;
  }

  /** 回答を直す。前の版に残し、関係する ID を拾い直す。変わったら true */
  function editAnswer(db, id, answer, opt) {
    var it = find(db, id);
    answer = String(answer == null ? '' : answer);
    if (!it || it.answer === answer) return false;
    var at = nowIso(opt && opt.now);
    pushPrev(it, at);
    pushHist(it, at, LABEL.answer, '', '回答を編集');
    it.answer = answer;
    setRefs(it);
    it.updatedAt = at;
    return true;
  }

  /** 消す。代表を消すと、その言い換えはまとめが外れて単独に戻る。lastId は下げない */
  function remove(db, id, opt) {
    var i = -1;
    // find と同じく最初の一致を消す
    for (var k = 0; k < db.items.length; k++) if (db.items[k].id === id) { i = k; break; }
    if (i < 0) return false;
    var at = nowIso(opt && opt.now);
    db.lastId = Math.max(db.lastId || 0, idNum(id));
    db.items.splice(i, 1);
    db.items.forEach(function (it) {
      if (it.mergedInto !== id) return;
      pushHist(it, at, LABEL.mergedInto, id, '（代表の削除でまとめが外れた）');
      it.mergedInto = '';
      it.updatedAt = at;
    });
    return true;
  }

  // ---------- 読む・絞り込み ----------
  /** 代表 id の言い換え（番号の順） */
  function aliasesOf(db, id) {
    return db.items.filter(function (x) { return x.mergedInto === id; }).sort(byId);
  }
  /** 代表 id → 言い換えの一覧（番号の順）。全件を 1 回だけなめる（一覧の描画と絞り込みで項目ごとに aliasesOf を呼ばない） */
  function aliasIndex(db) {
    var idx = Object.create(null);
    db.items.forEach(function (x) { if (x.mergedInto) (idx[x.mergedInto] = idx[x.mergedInto] || []).push(x); });
    Object.keys(idx).forEach(function (k) { idx[k].sort(byId); });
    return { of: function (id) { return idx[id] || []; } };
  }
  function byId(a, b) { return idNum(a.id) - idNum(b.id); }
  function low(s) { return String(s || '').normalize('NFKC').toLowerCase(); }

  /**
   * 代表と単独の項目を絞り込む（言い換えは代表に含めて見る）。f = { text, status, ref }
   * 検索は 質問・回答・根拠・理由・人のメモ・言い換えの質問。全角半角・大小を区別せず、空白で区切った語をすべて含むもの
   */
  function filter(db, f) {
    f = f || {};
    var words = low(f.text).split(/\s+/).filter(Boolean);
    // 入力は小文字でも受ける（ISS-12 → ISS-012）
    var refIn = f.ref ? String(f.ref).normalize('NFKC').trim().toUpperCase() : '';
    var ref = refIn ? (refsOf(refIn)[0] || refIn) : '';
    var ai = aliasIndex(db);
    return db.items.filter(function (it) {
      if (it.mergedInto) return false;
      if (f.status && it.status !== f.status) return false;
      var al = ai.of(it.id);
      if (ref) {
        var refs = it.refs.slice();
        al.forEach(function (a) { refs = refs.concat(a.refs); });
        if (refs.indexOf(ref) < 0) return false;
      }
      if (words.length) {
        var t = low([it.id, it.question, it.answer, it.source, it.reason, it.note].concat(al.map(function (a) { return a.id + '\n' + a.question; })).join('\n'));
        for (var i = 0; i < words.length; i++) if (t.indexOf(words[i]) < 0) return false;
      }
      return true;
    }).sort(byId);
  }

  /** 状態ごとの件数 */
  function counts(list) {
    var c = {};
    P().STATES.forEach(function (s) { c[s] = 0; });
    list.forEach(function (x) { c[x.status] = (c[x.status] || 0) + 1; });
    return c;
  }
  /** 種類の順に分ける。0 件の種類は出さない。[{ kind, items, counts }] */
  function byKind(list) {
    return P().KINDS.concat([P().OTHER]).map(function (k) {
      var items = list.filter(function (x) { return x.kind === k; });
      return { kind: k, items: items, counts: counts(items) };
    }).filter(function (gr) { return gr.items.length > 0; });
  }

  // ---------- 保存の形 ----------
  function toJson(db, opt) {
    var out = { app: 'qa-box', kind: 'qa', version: VERSION, savedAt: nowIso(opt && opt.now), lastId: db.lastId || 0, items: db.items };
    return JSON.stringify(out, null, 1);
  }

  function str(v, fixes, id, what) {
    if (v == null) return '';
    if (typeof v === 'string') return v;
    fixes.push({ id: id, what: what + 'が文字列でないので空にしました' });
    return '';
  }

  /** 読み込み。止めるときは Error（文はそのまま画面に出す）。{ db, fixes: [{ id, what }] } */
  function fromJson(text) {
    var d;
    try { d = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { throw new Error('qa.json を JSON として読めません'); }
    if (!d || typeof d !== 'object' || d.app !== 'qa-box' || d.kind !== 'qa' || !Array.isArray(d.items)) throw new Error('qa-box の Q&A のファイルではありません');
    if (typeof d.version !== 'number') throw new Error('qa-box の Q&A のファイルではありません');
    if (d.version > VERSION) throw new Error('新しい版のファイルです（version ' + d.version + '）。qa-box を新しくしてください');
    if (d.version < VERSION) throw new Error('古い版のファイルです（version ' + d.version + '）。読めません');
    var fixes = [], ids = Object.create(null), lastId = typeof d.lastId === 'number' && d.lastId > 0 ? Math.floor(d.lastId) : 0;
    var items = d.items.map(function (x, i) {
      if (!x || typeof x !== 'object' || typeof x.id !== 'string' || typeof x.question !== 'string') throw new Error((i + 1) + ' 件目の形が違います（番号か質問がありません）');
      if (has(ids, x.id)) throw new Error(x.id + ' が 2 回あります');
      ids[x.id] = 1;
      lastId = Math.max(lastId, idNum(x.id));
      var id = x.id;
      var it = {
        id: id, kind: str(x.kind, fixes, id, '種類'), status: str(x.status, fixes, id, '状態'),
        source: str(x.source, fixes, id, '根拠'), reason: str(x.reason, fixes, id, '理由'),
        question: x.question, answer: str(x.answer, fixes, id, '回答'), note: str(x.note, fixes, id, '人のメモ'),
        refs: [], mergedInto: str(x.mergedInto, fixes, id, 'まとめ'), edited: {}, history: [], prevAnswers: [],
        createdAt: str(x.createdAt, fixes, id, '作った日時'), updatedAt: str(x.updatedAt, fixes, id, '直した日時')
      };
      var k = P().normKind(it.kind);
      if (!k.ok || k.kind !== it.kind) { fixes.push({ id: id, what: '種類「' + it.kind + '」を「' + k.kind + '」にしました' }); it.kind = k.kind; }
      var s = P().normState(it.status);
      if (!s.ok || s.state !== it.status) { fixes.push({ id: id, what: '状態「' + it.status + '」を「' + s.state + '」にしました' }); it.status = s.state; }
      if (x.edited && typeof x.edited === 'object') BLOCK_FIELDS.forEach(function (f) { if (x.edited[f] === true) it.edited[f] = true; });
      if (Array.isArray(x.history)) x.history.slice(-HIST_MAX).forEach(function (h) {
        if (h && typeof h === 'object') it.history.push({ at: String(h.at || ''), field: String(h.field || ''), from: String(h.from == null ? '' : h.from), to: String(h.to == null ? '' : h.to) });
      });
      if (Array.isArray(x.prevAnswers)) x.prevAnswers.slice(0, PREV_MAX).forEach(function (p) {
        if (p && typeof p === 'object' && typeof p.answer === 'string') it.prevAnswers.push({ at: String(p.at || ''), replacedAt: String(p.replacedAt || ''), answer: p.answer });
      });
      setRefs(it);
      return it;
    });
    var db = { app: 'qa-box', kind: 'qa', version: VERSION, savedAt: typeof d.savedAt === 'string' ? d.savedAt : '', lastId: lastId, items: items };
    // まとめは 1 段だけ。無い番号・自分・言い換えを指すものは外す
    items.forEach(function (it) {
      if (!it.mergedInto) return;
      var to = find(db, it.mergedInto);
      if (!to || to === it || to.mergedInto) {
        fixes.push({ id: it.id, what: 'まとめ先「' + it.mergedInto + '」が' + (!to ? '無い' : to === it ? '自分' : '言い換え') + 'ので、まとめを外しました' });
        it.mergedInto = '';
      }
    });
    return { db: db, fixes: fixes };
  }

  // ---------- 文の道具 ----------
  function oneLine(s, n) {
    var t = String(s || '').replace(/\s+/g, ' ').trim();
    return n && t.length > n ? t.slice(0, n) + '…' : t;
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function localYmd(now) { var d = now != null ? new Date(now) : new Date(); return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()); }
  function localYmdhm(now) { var d = now != null ? new Date(now) : new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function topItems(db) { return db.items.filter(function (x) { return !x.mergedInto; }).sort(byId); }

  // ---------- まとめ（言い換え） ----------
  var MERGE_PROMPT = [
    '次の質問の一覧から、同じことを聞いている質問の組を探してください。',
    '返すのは次の形の行だけにしてください。前置き・説明は要りません。',
    '',
    '代表: Q-003 / まとめる: Q-017, Q-021',
    '',
    '規則:',
    '1. 同じことを聞いている（言い方が違うだけの）質問だけを組にする。似ていても別のことを聞いているものは組にしない',
    '2. 代表は、いちばん分かりやすい質問の番号にする',
    '3. 1 つの番号は 1 つの組にだけ入れる',
    '4. 確信が無い組は出さない。組が無ければ「組なし」とだけ返す'
  ].join('\n');

  function mergeLine(it) { return it.id + ' [' + it.kind + '] ' + oneLine(it.question, 200); }
  function mergeHead(k, n) {
    if (k === 1) {
      var h = MERGE_PROMPT + '\n\n';
      if (n > 1) h += '全部で ' + n + ' 通に分けて送ります。' + n + ' 通目を受け取るまでは「受け取りました（k / ' + n + '）」とだけ返し、' + n + ' 通目を受け取ったら、全部の通の質問を見て組を返してください。\n\n';
      return h + '（1 / ' + n + '）質問の一覧:\n';
    }
    return '（' + k + ' / ' + n + '）質問の一覧の続き:\n';
  }
  /** まとめの依頼文。まだまとめていない質問（代表と単独）を 1 通 max 字以内に区切る。{ parts, count } */
  function mergeRequest(db, max) {
    max = max || INPUT_MAX;
    var list = topItems(db);
    if (list.length < 2) return { parts: [], count: list.length };
    // 頭の長さは通の数で変わるので、多めに見積もって詰める（99 通として）
    var groups = [], cur = [], size = mergeHead(1, 99).length;
    list.forEach(function (it) {
      var line = mergeLine(it) + '\n';
      if (cur.length && size + line.length > max) { groups.push(cur); cur = []; size = mergeHead(2, 99).length; }
      cur.push(line);
      size += line.length;
    });
    if (cur.length) groups.push(cur);
    var n = groups.length;
    return { parts: groups.map(function (lines, i) { return mergeHead(i + 1, n) + lines.join(''); }), count: list.length };
  }

  var GROUP_RE = /代表\s*[:：]\s*(.+?)\s*[\/／|｜]?\s*まとめる\s*[:：]\s*(.+?)\s*$/;
  /** まとめの返答を読む。{ groups: [{ line, rep, members }], bad: [{ line, text, error }] } */
  function readGroups(text) {
    var groups = [], bad = [];
    String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n').forEach(function (line, i) {
      var m = line.normalize('NFKC').match(GROUP_RE);
      if (!m) return;
      var rep = P().normId(m[1]);
      var members = [], wrong = [];
      m[2].split(/[,、，\s]+/).forEach(function (s) {
        if (!s) return;
        var id = P().normId(s);
        if (id) { if (members.indexOf(id) < 0) members.push(id); } else wrong.push(s);
      });
      if (!rep) { bad.push({ line: i + 1, text: line.trim(), error: '代表の番号が読めません' }); return; }
      if (wrong.length) { bad.push({ line: i + 1, text: line.trim(), error: '番号として読めません: ' + wrong.join('、') }); return; }
      groups.push({ line: i + 1, rep: rep, members: members });
    });
    return { groups: groups, bad: bad };
  }

  /**
   * まとめの下見。チェックした組（checked[i] が真）を上から順にまとめたと仮定して、各組の扱いを決める。db は変えない。
   * [{ line, rep（そろえた後の代表）, given（返答の代表）, members（そろえた後）, ok, checked, warnings }]
   */
  function planMerge(db, groups, checked) {
    var into = {}, exists = {}, used = {};
    db.items.forEach(function (it) { exists[it.id] = 1; if (it.mergedInto) into[it.id] = it.mergedInto; });
    return groups.map(function (gr, i) {
      var warnings = [], ok = true;
      var missing = [gr.rep].concat(gr.members).filter(function (id) { return !has(exists, id); });
      if (missing.length) { ok = false; warnings.push('無い番号があります: ' + missing.join('、')); }
      var rep = gr.rep;
      if (has(into, rep)) { warnings.push(rep + ' は ' + into[rep] + ' にまとめる質問なので、代表を ' + into[rep] + ' にそろえました'); rep = into[rep]; }
      if (gr.members.indexOf(gr.rep) >= 0 || gr.members.indexOf(rep) >= 0) { ok = false; warnings.push('代表がまとめる側にも入っています'); }
      var members = [];
      gr.members.forEach(function (m) {
        if (m === rep || m === gr.rep || !has(exists, m)) return;
        if (has(used, m)) { warnings.push(m + ' は前の組でまとめるので、この組から外しました'); return; }
        if (into[m] === rep) { warnings.push(m + ' はすでに ' + rep + ' の言い換えなので外しました'); return; }
        if (has(into, m)) warnings.push(m + ' は ' + into[m] + ' の言い換えです。' + rep + ' へ付け替えます');
        members.push(m);
      });
      if (ok && !members.length) { ok = false; warnings.push('まとめる質問がありません'); }
      var on = ok && !!(checked && checked[i]);
      if (on) {
        members.forEach(function (m) {
          into[m] = rep;
          used[m] = 1;
          Object.keys(into).forEach(function (x) { if (into[x] === m) into[x] = rep; });
        });
      }
      return { line: gr.line, rep: rep, given: gr.rep, members: members, ok: ok, checked: on, warnings: warnings };
    });
  }

  function applyOne(db, rep, members, at) {
    var r = find(db, rep);
    members.forEach(function (m) {
      var it = find(db, m);
      if (!it || !r) return;
      db.items.forEach(function (x) {
        if (x.mergedInto !== m) return;
        pushHist(x, at, LABEL.mergedInto, m, rep);
        x.mergedInto = rep;
        x.updatedAt = at;
      });
      pushHist(it, at, LABEL.mergedInto, it.mergedInto, rep);
      it.mergedInto = rep;
      it.updatedAt = at;
      pushHist(r, at, LABEL.mergedInto, '', '言い換えに ' + m);
    });
    if (r) r.updatedAt = at;
  }
  /** 下見のうち、チェックした組を反映する。まとめた質問の数を返す */
  function applyMerge(db, pl, opt) {
    var at = nowIso(opt && opt.now), n = 0;
    pl.forEach(function (p) { if (p.checked) { applyOne(db, p.rep, p.members, at); n += p.members.length; } });
    return n;
  }
  /** まとめを外す（元の 1 件に戻る）。外したら true */
  function unmerge(db, id, opt) {
    var it = find(db, id);
    if (!it || !it.mergedInto) return false;
    var at = nowIso(opt && opt.now), rep = it.mergedInto;
    pushHist(it, at, 'まとめを外す', rep, '');
    it.mergedInto = '';
    it.updatedAt = at;
    var r = find(db, rep);
    if (r) { pushHist(r, at, 'まとめを外す', id, ''); r.updatedAt = at; }
    return true;
  }

  // ---------- 人に聞くこと・聞き直し ----------
  /** 状態が要確認・資料に無いもの（まとめた質問を除く） */
  function askList(db) { return topItems(db).filter(function (x) { return ASK_STATES.indexOf(x.status) >= 0; }); }
  /** 人に聞くことの文。0 件なら '' */
  function askText(db) {
    var list = askList(db);
    if (!list.length) return '';
    var out = ['人に聞くこと（' + list.length + ' 件）'];
    byKind(list).forEach(function (gr) {
      out.push('', '### ' + gr.kind);
      gr.items.forEach(function (it) { out.push('- ' + it.id + ' ' + oneLine(it.question, 100) + (it.reason ? '（' + oneLine(it.reason, 60) + '）' : '')); });
    });
    return out.join('\n') + '\n';
  }

  /** 状態が回答が怪しいもの（まとめた質問を除く） */
  function reaskList(db) { return topItems(db).filter(function (x) { return x.status === REASK_STATE; }); }
  function reaskBlock(it) { return '## ' + it.id + '\n### 質問\n' + it.question + '\n'; }
  /** 1 件を聞き直す文 */
  function reaskText(it) {
    return '次の質問に、指定の形式で答え直してください。見出しは「## ' + it.id + '」のままにしてください。\n\n' + reaskBlock(it);
  }
  function reaskCompose(list) {
    var notes = list.map(function (it) { return '- ' + it.id + ': 前回 ' + it.status + (it.reason ? '（' + oneLine(it.reason, 40) + '）' : ''); });
    return '次の質問に、指定の形式で答え直してください。見出しは「## Q-012」のような番号をそのまま使ってください。\n\n'
      + '前回の状態:\n' + notes.join('\n') + '\n\n' + list.map(reaskBlock).join('\n');
  }
  /** 複数をまとめて聞き直す文。1 通 max 字以内に、質問の切れ目で分ける。1 件で max を超える質問は単独の 1 通にして警告する */
  function reaskManyText(items, max) {
    max = max || INPUT_MAX;
    var parts = [], warnings = [], cur = [];
    items.forEach(function (it) {
      if (reaskCompose([it]).length > max) {
        if (cur.length) { parts.push(reaskCompose(cur)); cur = []; }
        parts.push(reaskCompose([it]));
        warnings.push(it.id + ' は 1 件で ' + max + ' 字を超えています。質問文を短くしてください');
        return;
      }
      if (cur.length && reaskCompose(cur.concat([it])).length > max) { parts.push(reaskCompose(cur)); cur = []; }
      cur.push(it);
    });
    if (cur.length) parts.push(reaskCompose(cur));
    return { parts: parts, warnings: warnings };
  }

  // ---------- 前の版との差分 ----------
  /** 行単位の差分（LCS）。[{ op: 'same'|'add'|'del', text }] */
  function diffLines(a, b) {
    var x = String(a || '').split('\n'), y = String(b || '').split('\n');
    var m = x.length, n = y.length, out = [], i, j;
    if (m * n > 1e6) return x.map(function (t) { return { op: 'del', text: t }; }).concat(y.map(function (t) { return { op: 'add', text: t }; }));
    var L = [];
    for (i = 0; i <= m; i++) L.push(new Uint32Array(n + 1));
    for (i = m - 1; i >= 0; i--) for (j = n - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    i = 0; j = 0;
    while (i < m && j < n) {
      if (x[i] === y[j]) { out.push({ op: 'same', text: x[i] }); i++; j++; }
      else if (L[i + 1][j] >= L[i][j + 1]) out.push({ op: 'del', text: x[i++] });
      else out.push({ op: 'add', text: y[j++] });
    }
    while (i < m) out.push({ op: 'del', text: x[i++] });
    while (j < n) out.push({ op: 'add', text: y[j++] });
    return out;
  }

  // ---------- Q&A 集 ----------
  /** md の見出しを min 段より浅くしない（コードの囲みの中は触らない） */
  function demote(md, min) {
    var fence = null;
    return String(md || '').split('\n').map(function (line) {
      var f = line.match(/^\s*(`{3,}|~{3,})/);
      if (f) {
        if (!fence) fence = f[1];
        else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
        return line;
      }
      if (fence) return line;
      var h = line.match(/^(#{1,6})(\s+.*)$/);
      if (h && h[1].length < min) return new Array(Math.min(6, min) + 1).join('#') + h[2];
      return line;
    }).join('\n');
  }
  function exportName(now) { return 'Q&A集_' + localYmd(now) + '.md'; }
  /** Q&A 集の md。種類の順に、言い換えは代表の中に入れる */
  function exportMd(db, opt) {
    var now = opt && opt.now;
    var tops = topItems(db), aliases = db.items.length - tops.length;
    var c = counts(tops);
    var out = [
      '# Q&A 集', '',
      '- 書き出し: ' + localYmdhm(now),
      '- 件数: ' + tops.length + ' 件' + (aliases ? '（言い換え ' + aliases + ' 件は代表の中）' : ''),
      '- 状態: ' + P().STATES.map(function (s) { return s + ' ' + c[s]; }).join('・'),
      '- 状態の意味: ' + P().STATES.map(function (s) { return s + ' = ' + STATE_NOTE[s]; }).join(' ／ ')
    ];
    byKind(tops).forEach(function (gr) {
      out.push('', '## ' + gr.kind);
      gr.items.forEach(function (it) {
        var al = aliasesOf(db, it.id);
        out.push('', '### ' + it.id + ' ' + oneLine(it.question, 60), '');
        out.push('- 状態: ' + it.status);
        if (it.source) out.push('- 根拠: ' + oneLine(it.source));
        if (it.reason) out.push('- 理由: ' + oneLine(it.reason));
        if (it.refs.length) out.push('- 関係: ' + it.refs.join(', '));
        if (al.length) out.push('- 言い換え: ' + al.map(function (a) { return a.id; }).join(', '));
        // 質問・回答などの区切りは太字の行にする（回答の中の見出しを #### に下げても、### の下に収まる）
        out.push('', '**質問**', '', demote(it.question, 4), '', '**回答**', '', demote(it.answer, 4));
        if (it.note) out.push('', '**人のメモ**', '', demote(it.note, 4));
        al.forEach(function (a) {
          out.push('', '#### 言い換え ' + a.id + '（' + a.status + '）' + oneLine(a.question, 60), '', '- 質問: ' + oneLine(a.question), '', demote(a.answer, 5));
        });
      });
    });
    return out.join('\n') + '\n';
  }

  // ---------- 指示文 ----------
  var PROMPT = [
    'あなたは案件の資料に基づいて答える回答係です。質問には、ソース（資料）に書かれていることを元に答えてください。資料に無いことを事実のように書いてはいけません。',
    '回答は必ず次の形式だけで返してください。前置き・後書きは付けず、全体を ```markdown のコードブロック 1 つに入れてください。',
    '',
    '## 形式（質問 1 つにつき 1 ブロック。複数の質問なら、ブロックを続けて並べる）',
    '',
    '```markdown',
    '## 新規',
    '種類: （下の種類のどれか 1 つ）',
    '状態: （下の状態のどれか 1 つ）',
    '根拠: （根拠にしたソースの名前。複数なら「、」でつなぐ。無ければ空欄）',
    '理由: （状態が確認済み以外のときだけ、その理由。確認済みなら空欄）',
    '### 質問',
    '（受け取った質問をそのまま）',
    '### 回答',
    '（回答の本文。Markdown で書く）',
    '```',
    '',
    '## 種類（どれにも当たらなければ「未分類」）',
    ''
  ].concat(P_KINDS()).concat([
    '',
    '## 状態',
    ''
  ]).concat(P_STATES()).concat([
    '',
    '## 規則',
    '',
    '1. 新しい質問の見出しは「## 新規」。質問の中で「Q-012」のように番号を指定されたら、その番号のまま「## Q-012」にする',
    '2. 資料に無いことを、資料に書いてあるかのように書かない。資料に無ければ状態を「資料に無い」にする',
    '3. 資料の別の箇所や一般論から推し量って答えたときは、状態を「回答が怪しい」にし、本文でも推測だと分かるように書く',
    '4. 1 つの回答に確かな部分と推測の部分が混ざるときは、確かでないほうの状態にする',
    '5. 回答の中の見出しは「####」以下を使う。「##」と「###」は使わない',
    '6. 表にできるものは Markdown の表にする。表のセルの中では改行しない（改行が要るときは <br> を使う）',
    '7. 課題・決定などの番号（ISS-012・DEC-003 など）が資料にあれば、回答の中にそのまま書く'
  ]).join('\n');

  function P_KINDS() {
    var Q = g.QbQaParse;
    return Q.KINDS.map(function (k) { return '- ' + k + ': ' + KIND_NOTE[k]; });
  }
  function P_STATES() {
    var Q = g.QbQaParse;
    return Q.STATES.map(function (s) { return '- ' + s + ': ' + STATE_NOTE[s]; });
  }

  var api = {
    VERSION: VERSION, PREV_MAX: PREV_MAX, HIST_MAX: HIST_MAX, INPUT_MAX: INPUT_MAX, PASTE_MAX: PASTE_MAX, QA_MAX: QA_MAX,
    ASK_STATES: ASK_STATES, REASK_STATE: REASK_STATE, EDIT_FIELDS: EDIT_FIELDS, LABEL: LABEL, STATE_NOTE: STATE_NOTE, KIND_NOTE: KIND_NOTE, PROMPT: PROMPT,
    empty: empty, find: find, nextId: nextId, idNum: idNum, refsOf: refsOf, plan: plan, apply: apply, edit: edit, editAnswer: editAnswer, remove: remove,
    aliasesOf: aliasesOf, aliasIndex: aliasIndex, filter: filter, counts: counts, byKind: byKind, toJson: toJson, fromJson: fromJson,
    MERGE_PROMPT: MERGE_PROMPT, mergeRequest: mergeRequest, readGroups: readGroups, planMerge: planMerge, applyMerge: applyMerge, unmerge: unmerge,
    askList: askList, askText: askText, reaskList: reaskList, reaskText: reaskText, reaskManyText: reaskManyText, diffLines: diffLines,
    demote: demote, exportName: exportName, exportMd: exportMd, oneLine: oneLine
  };
  g.QbQa = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
