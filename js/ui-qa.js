/*
 * Q&A の画面（ヘッダーの「Q&A」）。NotebookLM の返答を貼って取り込み、種類別に読み、まとめ・人に聞くこと・聞き直し・Q&A 集を作る。
 * 保存は <管理フォルダ>\notebooklm\qa\qa.json（控えは qa\history\）。貼った文・qa.json 由来の文字は textContent でだけ描く。
 * 描画の道具（h・toast・copyText）と管理フォルダの場所は app.js から ctx で受け取る。
 * 仕様: .claude/specs/qa-box-qa/
 */
(function (g) {
  'use strict';
  var Qa = g.QbQa, QP = g.QbQaParse, Md = g.QbMd, Store = g.QbStore;
  var QA_DIR = 'qa', QA_FILE = 'qa.json', HIST_DIR = 'history';
  var BACKUP_GAP = 10 * 60 * 1000, BACKUP_KEEP = 30;
  var BACKUP_RE = /^qa_\d{8}-\d{6}\.json$/;
  var STATE_CLASS = { '確認済み': 's-ok', '要確認': 's-ask', '回答が怪しい': 's-doubt', '資料に無い': 's-none' };
  var LIST_STEP = 100;          // 一覧に一度に出す件数（「もっと見る」で足す）
  var SEARCH_WAIT = 120;        // 検索・ID の欄に打ってから一覧を描き直すまで（ms）
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  var Q = null;   // Q&A の状態。フォルダを開き直すと作り直す
  var C = null;   // 最後に受け取った ctx
  var listTimer = 0;   // 検索の欄の待ち

  function fresh() {
    return {
      gen: Q ? Q.gen + 1 : 1,   // 開き直したら上げる。古い読み書きの結果を捨てる
      loading: false, loaded: false, db: null, error: '', fixes: [],
      rev: 0,                   // db を変えるたびに上げる。下見は作ったときの rev を持つ
      stamp: null,              // { size, lastModified }。最後に読んだ・書いた qa.json
      blocked: '',              // 保存が止まった理由
      lastBackup: 0, dirty: false, saving: false, exporting: false,
      paste: '', plan: null, planRev: 0, asNew: {},
      mergePaste: '', groups: null, mergeBad: [], checked: [], mergeRev: 0,
      parts: null,              // 2 通以上に分けた文 { title, list }
      f: { text: '', status: '', ref: '' },
      open: {},                 // details の開閉（描き直しで失わない）。key → 開いているか
      editing: '', confirmDelete: '',
      draft: null,              // 「直す」の入力中の値 { id, v: { key: 値 } }（描き直しで失わない）
      focusTo: '',              // 次の描き直しの後にフォーカスを置く要素（CSS の選び方）
      limit: LIST_STEP          // 一覧に出す件数
    };
  }
  Q = fresh();

  function reset() { clearTimeout(listTimer); Q = fresh(); }
  function canChange() { return Q.loaded && !Q.error && !Q.blocked && !Q.exporting; }
  function h(t, a, k) { return C.h(t, a, k); }
  function render() { if (C) C.render(); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function backupName(d) {
    return 'qa_' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '.json';
  }
  function qaPath() { return (C && C.admin ? C.admin : '<管理フォルダ>') + '\\notebooklm\\qa\\'; }

  // ---------- 読む ----------

  async function load() {
    var gen = Q.gen;
    Q.loading = true;
    var db = null, error = '', fixes = [], stamp = null;
    try {
      var nb = await C.nbDir(false);
      var qd = nb ? await Store.subDir(nb, QA_DIR, false) : null;
      var f = qd ? await Store.readFile(qd, QA_FILE) : null;
      if (!f) db = Qa.empty();
      else if (f.size > Qa.QA_MAX) error = 'qa.json が大きすぎます（20MB まで）';
      else {
        var text = await f.text();
        try { var r = Qa.fromJson(text); db = r.db; fixes = r.fixes; } catch (e) { error = e.message; }
        stamp = { size: f.size, lastModified: f.lastModified };
      }
    } catch (e) {
      error = 'qa.json を読めません: ' + C.errText(e);
    }
    if (gen !== Q.gen) return;
    Q.loading = false;
    Q.loaded = true;
    Q.db = db;
    Q.error = error;
    Q.fixes = fixes;
    Q.stamp = stamp;
    render();
  }

  // ---------- 書く（変更のたびに。書いている間の変更は、終わってからまとめて 1 回書く） ----------

  function save() {
    Q.dirty = true;
    if (Q.saving) return;
    Q.saving = true;
    var gen = Q.gen;
    (async function () {
      try {
        while (Q.gen === gen && Q.dirty && !Q.blocked) {
          Q.dirty = false;
          await writeOnce(gen);
        }
      } finally {
        if (Q.gen === gen) Q.saving = false;
      }
    })();
  }

  function stop(gen, msg) {
    if (gen !== Q.gen) return;
    Q.blocked = msg;
    Q.dirty = false;
    C.toast(msg, true);
    render();
  }

  async function writeOnce(gen) {
    var text = Qa.toJson(Q.db);
    var bytes = new Blob([text]).size;
    if (bytes > Qa.QA_MAX) return stop(gen, 'Q&A が大きすぎて保存できません（20MB まで）');
    var step = 'qa フォルダを作れません: ', hd = null;
    try {
      var nb = await C.nbDir(true);
      var qd = await Store.subDir(nb, QA_DIR, true);
      step = 'qa.json を読めません: ';
      var cur = await Store.readFile(qd, QA_FILE);
      if (gen !== Q.gen) return;
      var st = Q.stamp;
      if ((st && !cur) || (!st && cur) || (cur && (cur.size !== st.size || cur.lastModified !== st.lastModified))) {
        return stop(gen, 'qa.json がほかで書き換えられています。開き直してください');
      }
      if (cur && (!Q.lastBackup || Date.now() - Q.lastBackup >= BACKUP_GAP)) {
        step = '控えを書けません: ';
        hd = await Store.subDir(qd, HIST_DIR, true);
        var name = backupName(new Date());
        if ((await Store.fileNames(hd)).indexOf(name) < 0) await Store.writeFile(hd, name, await cur.arrayBuffer());
        Q.lastBackup = Date.now();
      }
      step = 'qa.json を書けません: ';
      await Store.writeFile(qd, QA_FILE, text);
      step = '';
      var after = await Store.readFile(qd, QA_FILE);
      if (!after || after.size !== bytes) return stop(gen, '書いた qa.json を確かめられません。開き直してください');
      if (gen !== Q.gen) return;
      Q.stamp = { size: after.size, lastModified: after.lastModified };
    } catch (e) {
      return stop(gen, step ? step + C.errText(e) : '書いた qa.json を確かめられません。開き直してください');
    }
    if (hd) await prune(hd);
  }

  /** 控えが 30 本を超えたら、名前の古い順に消す（qa_YYYYMMDD-HHMMSS.json の形のものだけ） */
  async function prune(hd) {
    try {
      var names = (await Store.fileNames(hd)).filter(function (n) { return BACKUP_RE.test(n); }).sort();
      for (var i = 0; i < names.length - BACKUP_KEEP; i++) await Store.removeFile(hd, names[i]);
    } catch (e) {
      C.toast('古い控えを消せません: ' + C.errText(e), true);
    }
  }

  /** db を変える。fn が false を返したら何もしない */
  function change(fn) {
    if (!canChange()) return false;
    if (fn(Q.db) === false) return false;
    Q.rev++;
    save();
    render();
    return true;
  }

  // ---------- 操作 ----------

  function copyParts(title, parts, warnings) {
    (warnings || []).forEach(function (w) { C.toast(w, true); });
    if (!parts.length) return;
    if (parts.length === 1) { Q.parts = null; C.copyText(parts[0], title); render(); return; }
    Q.parts = { title: title, list: parts };
    render();
  }

  function preview() {
    if (Q.paste.length > Qa.PASTE_MAX) { Q.plan = null; C.toast('貼った文が大きすぎます（1MB まで）', true); render(); return; }
    if (!Q.paste.trim()) { C.toast('返答を貼ってください', true); return; }
    Q.plan = Qa.plan(Q.db, Q.paste);
    Q.planRev = Q.rev;
    Q.asNew = {};
    if (!Q.plan.entries.length && !Q.plan.bad.length) C.toast('読めるブロックがありません。「## 新規」と「### 質問」「### 回答」の形か確かめてください', true);
    render();
  }
  function doImport() {
    if (!Q.plan) return;
    if (Q.planRev !== Q.rev) { Q.plan = null; C.toast('Q&A が変わったので、下見をやり直してください', true); render(); return; }
    var asNew = Object.keys(Q.asNew).filter(function (k) { return Q.asNew[k]; }).map(Number);
    var done = null, pl = Q.plan;
    // 下見と貼った文は change の描き直しの前に片付ける（描き直しを 2 回しない）
    var changed = change(function (db) {
      done = Qa.apply(db, pl, { asNew: asNew });
      if (done.added.length + done.updated.length === 0) return false;
      Q.plan = null;
      Q.paste = '';
      return true;
    });
    if (!done) return;
    C.toast('取り込みました: 追加 ' + done.added.length + ' 件・更新 ' + done.updated.length + ' 件・取り込まない ' + done.skipped.length + ' 件');
    if (!changed) { Q.plan = null; Q.paste = ''; render(); }
  }

  function mergePreview() {
    if (Q.mergePaste.length > Qa.PASTE_MAX) { C.toast('貼った文が大きすぎます（1MB まで）', true); return; }
    var r = Qa.readGroups(Q.mergePaste);
    Q.groups = r.groups;
    Q.mergeBad = r.bad;
    Q.checked = r.groups.map(function () { return false; });
    Q.mergeRev = Q.rev;
    if (!r.groups.length && !r.bad.length) C.toast('「代表: Q-003 / まとめる: Q-017」の形の行がありません', true);
    render();
  }
  function doMerge() {
    if (!Q.groups) return;
    if (Q.mergeRev !== Q.rev) { Q.groups = null; C.toast('Q&A が変わったので、下見をやり直してください', true); render(); return; }
    var pl = Qa.planMerge(Q.db, Q.groups, Q.checked), n = 0;
    change(function (db) {
      n = Qa.applyMerge(db, pl);
      if (!n) return false;
      Q.groups = null;
      Q.mergePaste = '';
      return true;
    });
    if (n) C.toast(n + ' 件を言い換えとしてまとめました');
  }

  async function writeExport() {
    if (!canChange()) return;
    Q.exporting = true;
    render();
    var name = Qa.exportName();
    try {
      var nb = await C.nbDir(true);
      var qd = await Store.subDir(nb, QA_DIR, true);
      await Store.writeFile(qd, name, Qa.exportMd(Q.db));
      C.toast('書き出しました: qa\\' + name + '。NotebookLM に入れるかは自分で決めてください（sources\\ には置いていません）');
    } catch (e) {
      C.toast('Q&A 集を書けません: ' + C.errText(e), true);
    } finally {
      Q.exporting = false;
      render();
    }
  }

  // ---------- 描画 ----------

  /**
   * 開閉を覚える details。kids の先頭は summary。def は初めて出すときに開くか。
   * kids の 2 つ目が関数なら、中身は開いたときに作る（閉じた前の版・履歴・言い換えを毎回組まない）
   */
  function fold(key, cls, kids, def) {
    var open = has(Q.open, key) ? Q.open[key] : !!def;
    var lazy = typeof kids[1] === 'function' ? kids[1] : null;
    var d = h('details', { class: cls || null, open: open, 'data-key': key }, lazy ? [kids[0]] : kids);
    var built = !lazy;
    var build = function () {
      if (built) return;
      built = true;
      [].concat(lazy()).forEach(function (k) { if (k) d.appendChild(k); });
    };
    if (open) build();
    d.addEventListener('toggle', function () {
      if (d.open) build();
      // 作ったときの開閉で届く toggle は記録しない（記録すると既定が最初の値で固まる）
      if (!has(Q.open, key) && d.open === !!def) return;
      Q.open[key] = d.open;
    });
    return d;
  }
  function mark(state) { return h('span', { class: 'mark qa-mark ' + (has(STATE_CLASS, state) ? STATE_CLASS[state] : ''), text: state }); }
  /** 回答の md を描く。描けない回答（壊れた入れ子など）は生の文字で出し、画面全体を止めない */
  function mdBox(text) {
    try { return Md.render(text); } catch (e) { return h('pre', { class: 'qa-pre', text: text }); }
  }
  function warnList(list) { return list.length ? h('ul', { class: 'qa-warn small' }, list.map(function (w) { return h('li', { text: w }); })) : null; }
  function textarea(id, value, label, rows, oninput) {
    var t = h('textarea', { id: id, rows: String(rows || 6), 'aria-label': label, spellcheck: 'false', disabled: !canChange() });
    t.value = value;
    t.addEventListener('input', function () { oninput(t.value); });
    return t;
  }
  /** 検索・ID の欄に打ったら、少し待って一覧の節だけを差し替える（欄は作り直さない。日本語の変換を切らない） */
  function later() {
    clearTimeout(listTimer);
    listTimer = setTimeout(updateList, SEARCH_WAIT);
  }
  function updateList() {
    listTimer = 0;
    var old = document.getElementById('qa-list');
    if (!old || !C || !Q.loaded || Q.error || !Q.db) return;
    Q.limit = LIST_STEP;
    old.parentNode.replaceChild(listSection(Qa.filter(Q.db, {})), old);
    var clr = document.getElementById('qa-clear');
    if (clr) clr.hidden = !(Q.f.text || Q.f.ref || Q.f.status);
  }
  /** 描き直しの後に、決めておいた要素へフォーカスを置く（app.js の render が呼ぶ）。置いたら true */
  function afterRender() {
    var sel = Q.focusTo;
    Q.focusTo = '';
    var el = sel ? document.querySelector(sel) : null;
    if (!el) return false;
    el.focus();
    return true;
  }
  function cardSel(id) { return 'article.qa-card[data-id="' + CSS.escape(id) + '"]'; }

  function statusSection() {
    var kids = [];
    if (Q.blocked) {
      kids.push(h('div', { class: 'warn', role: 'alert' }, [
        h('b', { text: '保存が止まりました: ' + Q.blocked }),
        h('div', { text: '保存できていない変更があります。開き直すと、最後に保存した状態に戻ります。読むこととコピーはできます' }),
        h('div', { class: 'row' }, [h('button', { class: 'small', text: '開き直す', onclick: function () { reset(); render(); } })])
      ]));
    }
    if (Q.fixes.length) {
      kids.push(fold('fixes', 'note', [
        h('summary', { text: '読み込みで直したところ: ' + Q.fixes.length + ' 件（次の変更のときに保存します）' }),
        h('ul', { class: 'small' }, Q.fixes.map(function (f) { return h('li', { text: f.id + ': ' + f.what }); }))
      ]));
    }
    return kids.length ? h('section', { id: 'qa-status', class: 'plain' }, kids) : null;
  }

  var ACTION_LABEL = { 'new': '新規', update: '更新', same: '同じ（取り込まない）', dup: '重複（取り込まない）' };
  function importSection() {
    var db = Q.db, pl = Q.plan;
    var kids = [
      h('summary', { text: '取り込み（NotebookLM の返答を貼る）' }),
      h('ol', { class: 'qa-steps small' }, [
        h('li', null, ['「指示文をコピー」で指示文を取り、NotebookLM のチャットに質問と一緒に貼る']),
        h('li', null, ['返ってきた回答（決まった形）をコピーして、下の欄に貼る']),
        h('li', null, ['「下見」で中身を確かめてから「取り込む」'])
      ]),
      h('div', { class: 'row' }, [h('button', { text: '指示文をコピー', onclick: function () { C.copyText(Qa.PROMPT, '指示文'); } })]),
      textarea('qa-paste', Q.paste, 'NotebookLM の返答を貼る欄', 8, function (v) { Q.paste = v; }),
      h('div', { class: 'row' }, [
        h('button', { text: '下見', class: pl ? '' : 'primary', disabled: !canChange(), onclick: preview }),
        pl ? h('button', { class: 'primary', text: '取り込む（' + pl.entries.filter(function (e, i) { return e.action === 'new' || e.action === 'update' || Q.asNew[i]; }).length + ' 件）', disabled: !canChange(), onclick: doImport }) : null,
        pl ? h('button', { text: 'やめる', onclick: function () { Q.plan = null; render(); } }) : null
      ])
    ];
    if (pl) {
      if (pl.entries.length) {
        kids.push(h('div', { class: 'scroll qa-plan' }, [h('table', null, [
          h('thead', null, [h('tr', null, ['番号', '扱い', '種類・状態', '質問', '知らせ'].map(function (t) { return h('th', { scope: 'col', text: t }); }))]),
          h('tbody', null, pl.entries.map(function (e, i) {
            var canNew = e.action === 'update' || e.action === 'dup';
            // 「更新」は回答がどう変わるかを畳んで見せる
            var cur = e.action === 'update' && !Q.asNew[i] ? Qa.find(db, e.id) : null;
            var diff = cur && cur.answer !== e.block.answer ? fold('pd:' + i + ':' + e.id, 'qa-fold', [h('summary', { class: 'small', text: '回答の差分' }), function () { return diffBox(cur.answer, e.block.answer); }]) : null;
            return h('tr', { 'data-rel': 'p' + i }, [
              h('td', { text: e.id }),
              h('td', null, [h('span', { class: 'qa-act a-' + e.action, text: Q.asNew[i] ? '新規として追加' : ACTION_LABEL[e.action] }),
                canNew ? h('label', { class: 'small qa-asnew' }, [h('input', { type: 'checkbox', 'data-op': 'asnew', checked: !!Q.asNew[i], onchange: function (ev) { Q.asNew[i] = ev.target.checked; render(); } }), ' 新規として追加']) : null]),
              h('td', null, [h('div', { class: 'small', text: e.block.fields.kind }), mark(e.block.fields.status)]),
              h('td', { class: 'qa-q' }, [h('div', { text: Qa.oneLine(e.block.question, 120) }), diff]),
              h('td', null, [warnList(e.warnings)])
            ]);
          }))
        ])]));
      }
      if (pl.bad.length) {
        kids.push(h('div', { class: 'warn' }, [h('b', { text: '読めないブロック ' + pl.bad.length + ' 件' }),
          h('ul', { class: 'small' }, pl.bad.map(function (b) { return h('li', { text: b.line + ' 行目（' + b.label + '）: ' + b.error }); }))]));
      }
    }
    return h('section', { id: 'qa-import' }, [fold('import', '', kids, !db.items.length || !!pl || !!Q.paste)]);
  }

  function partsBox() {
    if (!Q.parts) return null;
    var p = Q.parts;
    return h('div', { class: 'qa-parts' }, [
      h('p', { class: 'small', text: p.title + 'が長いので ' + p.list.length + ' 通に分けました。上から順に NotebookLM に貼ってください' }),
      h('div', { class: 'row' }, p.list.map(function (t, i) {
        return h('button', { class: 'small', text: (i + 1) + ' / ' + p.list.length + ' をコピー', onclick: function () { C.copyText(t, p.title + '（' + (i + 1) + ' / ' + p.list.length + '）'); } });
      }).concat([h('button', { class: 'small quiet', text: '閉じる', onclick: function () { Q.parts = null; render(); } })]))
    ]);
  }

  function mergeBox() {
    var db = Q.db;
    var kids = [
      h('h3', { text: '言い換えをまとめる' }),
      h('p', { class: 'small muted', text: '依頼文を NotebookLM に貼ると、同じことを聞いている質問の組が返ってきます。返答を貼って下見し、まとめてよい組にチェックを付けます' }),
      h('div', { class: 'row' }, [h('button', { text: 'まとめの依頼文をコピー', onclick: function () {
        var r = Qa.mergeRequest(db);
        if (!r.parts.length) { C.toast('まとめる質問が 2 件以上ありません', true); return; }
        copyParts('まとめの依頼文', r.parts);
      } })]),
      textarea('qa-merge-paste', Q.mergePaste, 'まとめの返答を貼る欄', 4, function (v) { Q.mergePaste = v; }),
      h('div', { class: 'row' }, [
        h('button', { text: '下見', disabled: !canChange(), onclick: mergePreview }),
        Q.groups ? h('button', { class: 'primary', text: 'まとめる（' + Q.checked.filter(Boolean).length + ' 組）', disabled: !canChange() || !Q.checked.some(Boolean), onclick: doMerge }) : null,
        Q.groups ? h('button', { text: 'やめる', onclick: function () { Q.groups = null; render(); } }) : null
      ])
    ];
    if (Q.groups) {
      var pl = Qa.planMerge(db, Q.groups, Q.checked);
      var q = function (id) { var it = Qa.find(db, id); return it ? Qa.oneLine(it.question, 80) : '（無い番号）'; };
      kids.push(h('ul', { class: 'qa-groups' }, pl.map(function (p, i) {
        return h('li', { class: p.ok ? '' : 'is-ng', 'data-rel': 'g' + i }, [
          h('label', null, [h('input', { type: 'checkbox', 'data-op': 'check', checked: p.checked, disabled: !p.ok, 'aria-label': (i + 1) + ' 組目をまとめる', onchange: function (ev) { Q.checked[i] = ev.target.checked; render(); } }),
            h('b', { text: ' 代表 ' + p.rep }), h('span', { text: ' ' + q(p.rep) })]),
          h('ul', null, p.members.map(function (m) { return h('li', null, [h('b', { text: m + ' ' }), h('span', { text: q(m) })]); })),
          warnList(p.warnings)
        ]);
      })));
      if (Q.mergeBad.length) kids.push(h('div', { class: 'warn small' }, Q.mergeBad.map(function (b) { return h('div', { text: b.line + ' 行目: ' + b.error + '（' + b.text + '）' }); })));
    }
    return h('div', { class: 'qa-box' }, kids);
  }

  function askBox() {
    var list = Qa.askList(Q.db);
    var body = list.length ? Qa.askText(Q.db) : '';
    return h('div', { class: 'qa-box' }, [
      h('h3', { text: '人に聞くこと' }),
      fold('ask', 'qa-ask', [
        h('summary', { text: '一覧 ' + list.length + ' 件（要確認・資料に無い）' }),
        list.length ? h('pre', { class: 'qa-pre', text: body }) : h('p', { class: 'muted small', text: '人に聞くことはありません' })
      ]),
      h('div', { class: 'row' }, [h('button', { text: '人に聞くことをコピー', onclick: function () {
        if (!list.length) { C.toast('人に聞くことはありません'); return; }
        C.copyText(body, '人に聞くこと ' + list.length + ' 件');
      } })]),
      h('p', { class: 'small muted', text: '答えが来たら、カードの「直す」で人のメモに書き、状態を「確認済み」にします' })
    ]);
  }

  function reaskBox() {
    var list = Qa.reaskList(Q.db);
    return h('div', { class: 'qa-box' }, [
      h('h3', { text: '聞き直し' }),
      h('div', { class: 'row' }, [h('button', { text: '怪しい回答を聞き直す（' + list.length + ' 件）', disabled: !list.length, onclick: function () {
        var r = Qa.reaskManyText(list);
        copyParts('聞き直しの文', r.parts, r.warnings);
      } })]),
      h('p', { class: 'small muted', text: '状態が「回答が怪しい」の質問を、番号つきで答え直させる文にします。返答は上の取り込みに貼ります' })
    ]);
  }

  function exportBox() {
    return h('div', { class: 'qa-box' }, [
      h('h3', { text: 'Q&A 集' }),
      h('div', { class: 'row' }, [h('button', { text: Q.exporting ? '書き出しています…' : 'Q&A 集を書き出す', disabled: !canChange() || !Q.db.items.length, onclick: writeExport })]),
      h('p', { class: 'small muted', text: qaPath() + Qa.exportName() + ' に、種類別・状態の印つきで書きます（同じ日は上書き）' })
    ]);
  }

  /** ときどき使う道具（まとめ・人に聞くこと・聞き直し・Q&A 集）。既定は畳んで、毎回使う一覧を上に寄せる */
  function toolsSection() {
    var ask = Qa.askList(Q.db).length, reask = Qa.reaskList(Q.db).length;
    return h('section', { id: 'qa-tools' }, [fold('tools', 'qa-tools-fold', [
      h('summary', null, [h('h2', { text: 'NotebookLM・人とのやりとり' }),
        h('span', { class: 'small muted', text: 'まとめ・人に聞くこと ' + ask + ' 件・聞き直し ' + reask + ' 件・Q&A 集' })]),
      partsBox(),
      h('div', { class: 'qa-grid' }, [mergeBox(), askBox(), reaskBox(), exportBox()])
    ], !!(Q.parts || Q.groups))]);
  }

  function filterSection(all) {
    var c = Qa.counts(all);
    var btn = function (st, label, n) {
      var on = Q.f.status === st;
      return h('button', { class: 'small qa-chip' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false', text: label + ' ' + n, onclick: function () { Q.f.status = st; Q.limit = LIST_STEP; render(); } });
    };
    var input = function (id, key, label, ph) {
      var el = h('input', { id: id, type: 'search', 'aria-label': label, placeholder: ph });
      var composing = false;
      el.value = Q.f[key];
      // 変換中は一覧を描き直さない。確定してから描く
      el.addEventListener('compositionstart', function () { composing = true; });
      el.addEventListener('compositionend', function () { composing = false; Q.f[key] = el.value; later(); });
      el.addEventListener('input', function (ev) { Q.f[key] = el.value; if (composing || ev.isComposing) return; later(); });
      return el;
    };
    return h('section', { id: 'qa-filter' }, [
      h('div', { class: 'row qa-chips', role: 'group', 'aria-label': '状態で絞り込む' }, [btn('', 'すべて', all.length)].concat(QP.STATES.map(function (s) { return btn(s, s, c[s]); }))),
      h('div', { class: 'row qa-inputs' }, [
        input('qa-search', 'text', '検索', '検索（質問・回答・根拠・メモ）'),
        input('qa-ref', 'ref', '関係する ID で絞り込む', 'ID（例 ISS-012）'),
        // 欄に打っても節を作り直さないので、ボタンは常に作って hidden で出し分ける
        h('button', { id: 'qa-clear', class: 'small quiet', text: '絞り込みを外す', hidden: !(Q.f.text || Q.f.ref || Q.f.status), onclick: function () { Q.f = { text: '', status: '', ref: '' }; Q.limit = LIST_STEP; render(); } })
      ])
    ]);
  }

  function diffBox(prev, cur) {
    return h('pre', { class: 'qa-diff' }, Qa.diffLines(prev, cur).map(function (d) {
      return h('span', { class: 'd-' + d.op, text: (d.op === 'add' ? '+ ' : d.op === 'del' ? '- ' : '  ') + d.text + '\n' });
    }));
  }

  function endEdit(id) {
    Q.editing = '';
    Q.draft = null;
    Q.focusTo = cardSel(id) + ' button[data-op="edit"]';
  }

  function editForm(it) {
    var fields = {};
    // 入力中の値は Q.draft に持つ（ほかの操作で描き直しても消さない）
    if (!Q.draft || Q.draft.id !== it.id) Q.draft = { id: it.id, v: {} };
    var dv = Q.draft.v;
    var keep = function (key, el) {
      el.value = has(dv, key) ? dv[key] : it[key];
      el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', function () { dv[key] = el.value; });
      fields[key] = el;
      return el;
    };
    var sel = function (key, opts) {
      var s = keep(key, h('select', { 'aria-label': Qa.LABEL[key] }, opts.map(function (o) { return h('option', { value: o, text: o }); })));
      return h('label', { class: 'qa-field' }, [h('span', { text: Qa.LABEL[key] }), s]);
    };
    var txt = function (key, rows) {
      var t = keep(key, h(rows ? 'textarea' : 'input', rows ? { rows: String(rows), 'aria-label': Qa.LABEL[key] } : { type: 'text', 'aria-label': Qa.LABEL[key] }));
      return h('label', { class: 'qa-field' + (rows ? ' wide' : '') }, [h('span', { text: Qa.LABEL[key] }), t]);
    };
    return h('div', { class: 'qa-edit' }, [
      sel('kind', QP.KINDS.concat([QP.OTHER])), sel('status', QP.STATES), txt('source'), txt('reason'), txt('note', 3), txt('answer', 8),
      h('div', { class: 'row' }, [
        h('button', { class: 'primary small', text: '保存', 'data-op': 'save', disabled: !canChange(), onclick: function () {
          var id = it.id;
          var changed = change(function (db) {
            var n = 0;
            Qa.EDIT_FIELDS.forEach(function (k) { if (Qa.edit(db, id, k, fields[k].value)) n++; });
            if (Qa.editAnswer(db, id, fields.answer.value)) n++;
            endEdit(id);
            return n > 0;
          });
          if (!changed) { endEdit(id); render(); }
        } }),
        h('button', { class: 'small', text: 'やめる', 'data-op': 'cancel-edit', onclick: function () { endEdit(it.id); render(); } })
      ])
    ]);
  }

  function card(it, ai) {
    var al = ai.of(it.id);
    var kids = [
      h('div', { class: 'qa-card-head' }, [h('span', { class: 'qa-id', text: it.id }), mark(it.status), it.edited.status ? h('span', { class: 'small muted', text: '（手で直した）' }) : null]),
      h('div', { class: 'qa-question', text: it.question })
    ];
    if (Q.editing === it.id) kids.push(editForm(it));
    else {
      kids.push(h('div', { class: 'qa-answer' }, [mdBox(it.answer)]));
      var meta = [];
      if (it.source) meta.push(h('div', null, [h('span', { class: 'qa-k', text: '根拠' }), h('span', { text: it.source })]));
      if (it.reason) meta.push(h('div', null, [h('span', { class: 'qa-k', text: '理由' }), h('span', { text: it.reason })]));
      var refs = it.refs.slice();
      al.forEach(function (a) { a.refs.forEach(function (r) { if (refs.indexOf(r) < 0) refs.push(r); }); });
      if (refs.length) meta.push(h('div', null, [h('span', { class: 'qa-k', text: '関係' })].concat(refs.map(function (r) {
        return h('button', { class: 'link qa-ref', text: r, 'data-op': 'ref:' + r, 'aria-label': r + ' で絞り込む', onclick: function () {
          Q.f.ref = r;
          Q.limit = LIST_STEP;
          Q.focusTo = '#qa-reftag';
          render();
        } });
      }))));
      if (it.note) meta.push(h('div', { class: 'qa-note' }, [h('span', { class: 'qa-k', text: '人のメモ' }), h('span', { text: it.note })]));
      if (meta.length) kids.push(h('div', { class: 'qa-meta small' }, meta));
    }
    // 言い換え・前の版・履歴の中身は開いたときに作る
    if (al.length) {
      kids.push(fold('al:' + it.id, 'qa-fold', [h('summary', { text: '言い換え ' + al.length + ' 件' }), function () {
        return al.map(function (a) {
          return h('div', { class: 'qa-alias' }, [
            h('div', { class: 'qa-card-head' }, [h('span', { class: 'qa-id', text: a.id }), mark(a.status),
              h('button', { class: 'small', text: 'まとめを外す', 'data-op': 'unmerge:' + a.id, disabled: !canChange(), 'aria-label': a.id + ' のまとめを外す', onclick: function () { change(function (db) { return Qa.unmerge(db, a.id); }); } })]),
            h('div', { class: 'qa-question', text: a.question }),
            h('div', { class: 'qa-answer' }, [mdBox(a.answer)])
          ]);
        });
      }]));
    }
    if (it.prevAnswers.length) {
      kids.push(fold('prev:' + it.id, 'qa-fold', [h('summary', { text: '前の版 ' + it.prevAnswers.length + ' 件' }), function () {
        return it.prevAnswers.map(function (p, i) {
          var next = i === 0 ? it.answer : it.prevAnswers[i - 1].answer;
          return h('div', { class: 'qa-prev' }, [h('div', { class: 'small muted', text: (p.replacedAt ? p.replacedAt.slice(0, 16).replace('T', ' ') : '') + ' に置き換えた版（− 前 ／ ＋ 後）' }), diffBox(p.answer, next)]);
        });
      }]));
    }
    kids.push(fold('hist:' + it.id, 'qa-fold', [h('summary', { text: '履歴 ' + it.history.length + ' 件' }), function () {
      return h('ul', { class: 'small qa-hist' }, it.history.slice(-50).reverse().map(function (x) {
        return h('li', { text: x.at.slice(0, 16).replace('T', ' ') + '　' + x.field + (x.from || x.to ? ': ' + Qa.oneLine(x.from, 40) + ' → ' + Qa.oneLine(x.to, 40) : '') });
      }));
    }]));
    var ops = [
      h('button', { class: 'small', text: '直す', 'data-op': 'edit', disabled: !canChange(), 'aria-label': it.id + ' を直す', onclick: function () {
        Q.editing = it.id;
        Q.draft = null;
        Q.confirmDelete = '';
        Q.focusTo = cardSel(it.id) + ' .qa-edit select';
        render();
      } }),
      h('button', { class: 'small', text: '聞き直しの文をコピー', 'data-op': 'reask', 'aria-label': it.id + ' の聞き直しの文をコピー', onclick: function () { C.copyText(Qa.reaskText(it), it.id + ' の聞き直しの文'); } }),
      h('button', { class: 'small quiet', text: '削除', 'data-op': 'del', disabled: !canChange(), 'aria-label': it.id + ' を削除', onclick: function () {
        Q.confirmDelete = it.id;
        Q.focusTo = cardSel(it.id) + ' button[data-op="cancel-del"]';
        render();
      } })
    ];
    if (Q.confirmDelete === it.id) {
      ops = [h('div', { class: 'qa-confirm', role: 'group', 'aria-label': '削除の確認' }, [
        h('span', { text: it.id + ' を消します。' + (al.length ? '言い換え ' + al.length + ' 件はまとめが外れて単独に戻ります。' : '') + '消した Q&A は控えからしか戻せません' }),
        h('button', { class: 'small danger', text: '消す', 'data-op': 'do-del', disabled: !canChange(), onclick: function () {
          Q.confirmDelete = '';
          Q.focusTo = '#qa-list h2';
          if (change(function (db) { return Qa.remove(db, it.id); })) C.toast(it.id + ' を消しました');
        } }),
        h('button', { class: 'small', text: 'やめる', 'data-op': 'cancel-del', onclick: function () {
          Q.confirmDelete = '';
          Q.focusTo = cardSel(it.id) + ' button[data-op="del"]';
          render();
        } })
      ])];
    }
    kids.push(h('div', { class: 'qa-ops' }, ops));
    return h('article', { class: 'qa-card', 'data-id': it.id, 'data-rel': it.id }, kids);
  }

  function listSection(all) {
    var list = Qa.filter(Q.db, Q.f);
    // 直している項目は、絞り込みで外れても出し続ける（入力中の値を消さない）
    if (Q.editing && !list.some(function (x) { return x.id === Q.editing; })) {
      var ed = Qa.find(Q.db, Q.editing);
      if (ed && !ed.mergedInto) list = list.concat([ed]);
    }
    var ai = Qa.aliasIndex(Q.db);
    var head = [h('h2', { text: '種類別の Q&A', tabindex: '-1' }), h('span', { class: 'count', text: list.length + ' / ' + all.length + ' 件' })];
    // 関係する ID で絞り込んでいることを一覧の頭でも見せ、ここで外せるようにする
    if (Q.f.ref) head.push(h('button', { id: 'qa-reftag', class: 'small qa-chip on', text: 'ID: ' + Q.f.ref + ' ×', 'aria-label': 'ID ' + Q.f.ref + ' の絞り込みを外す', onclick: function () {
      Q.f.ref = '';
      Q.focusTo = '#qa-list h2';
      render();
    } }));
    var kids = [h('div', { class: 'sec-head' }, head)];
    if (!all.length) kids.push(h('p', { class: 'muted', text: 'まだ Q&A がありません。上の「取り込み」から NotebookLM の返答を貼ってください' }));
    else if (!list.length) kids.push(h('p', { class: 'muted', text: '当てはまる Q&A はありません' }));
    // 一度に出すのは Q.limit 件まで（種類の見出しの件数と内訳は全件で数える）
    var left = Q.limit;
    Qa.byKind(list).forEach(function (gr) {
      if (left <= 0) return;
      var shown = gr.items.slice(0, left);
      left -= shown.length;
      var sum = QP.STATES.filter(function (s) { return gr.counts[s]; }).map(function (s) { return s + ' ' + gr.counts[s]; }).join('・');
      kids.push(fold('kind:' + gr.kind, 'qa-kind', [
        h('summary', null, [h('span', { class: 'qa-kind-name', text: gr.kind }), h('span', { class: 'count', text: gr.items.length + ' 件' }), h('span', { class: 'small muted', text: sum })])
      ].concat(shown.map(function (it) { return card(it, ai); })), true));
    });
    if (list.length > Q.limit) {
      kids.push(h('div', { class: 'row' }, [h('button', { text: 'もっと見る（残り ' + (list.length - Q.limit) + ' 件）', onclick: function () { Q.limit += LIST_STEP; render(); } })]));
    }
    return h('section', { id: 'qa-list' }, kids);
  }

  /** Q&A の画面の節（app.js の render が並べる） */
  function sections(ctx) {
    C = ctx;
    if (!ctx.admin) {
      return [h('section', { id: 'qa-none' }, [h('h2', { text: 'Q&A' }),
        h('p', { class: 'warn', text: '管理フォルダがありません。案件のフォルダに『00_管理』（または『管理』）を作ってから選び直してください。Q&A は管理フォルダの notebooklm\\qa\\ に保存します' })])];
    }
    if (!Q.loaded) {
      if (!Q.loading) load();
      return [h('section', { id: 'qa-loading' }, [h('p', { class: 'muted', text: 'Q&A を読んでいます…' })])];
    }
    if (Q.error) {
      return [h('section', { id: 'qa-error' }, [h('h2', { text: 'Q&A を開けません' }),
        h('p', { class: 'warn', role: 'alert', text: Q.error }),
        h('p', { text: qaPath() + 'history\\ の控えを ' + qaPath() + 'qa.json に写して開き直してください。qa.json には触っていません' }),
        h('div', { class: 'row' }, [h('button', { text: '開き直す', onclick: function () { reset(); render(); } })])])];
    }
    var all = Qa.filter(Q.db, {});
    return [statusSection(), importSection(), toolsSection(), filterSection(all), listSection(all)];
  }

  g.QbQaUi = { sections: sections, reset: reset, afterRender: afterRender, state: function () { return Q; } };
})(typeof globalThis !== 'undefined' ? globalThis : this);
