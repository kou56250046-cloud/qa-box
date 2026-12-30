/*
 * NotebookLM の返答（決まった形のブロック）を読む。DOM を使わない（Node のテストからも読む）。
 * 旧 qa-box（bunsekiya-manage/qa-box/src/js/parse.js）の写し。項目を種類・状態・根拠・理由に、状態の語を 4 つにした。
 *   ## 新規            ← 聞き直しで番号を指定されたら ## Q-012
 *   種類: 要件・仕様
 *   状態: 確認済み
 *   根拠: ○○.pdf
 *   理由: …
 *   ### 質問
 *   …
 *   ### 回答
 *   …（Markdown）
 * 仕様: .claude/specs/qa-box-qa/
 */
(function (g) {
  'use strict';

  var KINDS = ['案件の理解', '業務の理解', '提供データの理解', '要件・仕様', '設計・開発', 'テスト', '運用・移行', '進め方・体制'];
  var OTHER = '未分類';
  var STATES = ['確認済み', '要確認', '回答が怪しい', '資料に無い'];
  var FALLBACK = '要確認';

  // 表記ゆれ → 決まった語。比べるのは norm した形どうし
  var KIND_ALIAS = {
    '案件の理解': ['案件', '案件理解', '案件の概要', '案件概要', '背景', '目的'],
    '業務の理解': ['業務', '業務理解', '業務フロー', '業務の流れ'],
    '提供データの理解': ['提供データ', '提供データ理解', 'データ', 'データの理解', '受領データ', 'データ理解'],
    '要件・仕様': ['要件', '仕様', '要件定義', '要件仕様'],
    '設計・開発': ['設計', '開発', '実装', '設計開発'],
    'テスト': ['試験', '検証', 'テスト'],
    '運用・移行': ['運用', '移行', '保守', '運用移行'],
    '進め方・体制': ['進め方', '体制', '進捗', '進め方体制', 'プロジェクト管理'],
    '未分類': ['その他', '未分類']
  };
  var STATE_ALIAS = {
    '確認済み': ['確認済', '確定', '明記', '確認済み'],
    '要確認': ['要確認', '未確定', '食い違い', '確認中'],
    '回答が怪しい': ['怪しい', 'あやしい', '推測', '提案', '回答が怪しい'],
    '資料に無い': ['資料にない', '資料に無い', '資料に無し', '資料なし', '記載なし', '記載無し', '不明']
  };

  var META = {
    '種類': 'kind', '分類': 'kind', 'カテゴリ': 'kind',
    '状態': 'status', 'ステータス': 'status',
    '根拠': 'source', '根拠ソース': 'source', 'ソース': 'source', '出典': 'source',
    '理由': 'reason', '要確認の理由': 'reason'
  };
  var META_RE = /^\s*([^:：\s][^:：]{0,9}?)\s*[:：]\s*(.*)$/;
  var SECTION_RE = /^\s*###\s*(質問|回答)\s*$/;
  var HEAD_RE = /^\s*##\s+(.*?)\s*$/;

  /** 比べるための形。NFKC・空白・強調・括弧・中黒・スラッシュを除く */
  function norm(s) {
    return String(s == null ? '' : s).normalize('NFKC').replace(/[\s*`【】\[\]「」『』()（）・･\/／:：]/g, '');
  }

  // [別名の norm, 決まった語] を、長い別名から並べる（「未確定」を「確定」より先に当てる）
  function aliasList(table) {
    var out = [];
    Object.keys(table).forEach(function (k) {
      out.push([norm(k), k]);
      table[k].forEach(function (a) { out.push([norm(a), k]); });
    });
    return out.sort(function (a, b) { return b[0].length - a[0].length; });
  }
  var KIND_LIST = aliasList(KIND_ALIAS), STATE_LIST = aliasList(STATE_ALIAS);

  function pick(list, s) {
    var v = norm(s);
    if (!v) return null;
    var i;
    for (i = 0; i < list.length; i++) if (list[i][0] === v) return list[i][1];
    for (i = 0; i < list.length; i++) if (v.indexOf(list[i][0]) >= 0) return list[i][1];
    return null;
  }

  /** 状態の語にそろえる。{ state, ok, raw } */
  function normState(s) {
    var hit = pick(STATE_LIST, s);
    if (hit) return { state: hit, ok: true };
    return { state: FALLBACK, ok: false, raw: String(s == null ? '' : s).trim() };
  }
  /** 種類の語にそろえる。{ kind, ok, raw } */
  function normKind(s) {
    var hit = pick(KIND_LIST, s);
    if (hit) return { kind: hit, ok: true };
    return { kind: OTHER, ok: false, raw: String(s == null ? '' : s).trim() };
  }

  /** ID: Q-12 / Q12 / q-012 / Ｑ－１２ → Q-012。「新規」や空は null */
  function normId(s) {
    var m = String(s || '').normalize('NFKC').match(/^\s*[Qq]\s*[-ー−]?\s*(\d{1,5})(?![0-9])/);
    return m ? 'Q-' + pad3(+m[1]) : null;
  }
  function pad3(n) { var s = String(n); while (s.length < 3) s = '0' + s; return s; }

  var FENCE_RE = /^\s*(`{3,}|~{3,})\s*([\w-]*)\s*$/;
  /** i 行目から先の、最初の空でない行がブロックの始まり（「## 」）か */
  function nextIsHead(lines, i) {
    for (; i < lines.length; i++) if (lines[i].trim()) return /^\s*##(?!#)\s/.test(lines[i]);
    return false;
  }

  /**
   * ```markdown の囲みを外す。囲みが複数あれば中身をつなぐ（囲みの外の前置き・後書きは捨てる）。囲みが無ければ全文。
   * 言語名なしの ``` は外側の閉じか内側のコードの開きか見分けられない。閉じたと見た後に文が続き、次に言語名なしの ``` が来て、
   * その次が「## 」で始まらなければ、内側のコードだったとして中身ごと戻す（回答の中のコードを黙って捨てない）
   */
  function unwrap(text) {
    var t = String(text == null ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    if (!/^\s*##\s/m.test(t)) return t;
    var lines = t.split('\n'), out = [];
    var outer = null, inner = 0, found = false;
    var closed = null;   // 外側を閉じたと見た囲み { fence, line, pending: [その後の行] }
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i], m = line.match(FENCE_RE);
      if (!outer) {
        if (m && (m[2] === '' || /^(markdown|md)$/i.test(m[2]))) {
          if (closed && m[2] === '' && m[1][0] === closed.fence[0] && closed.pending.some(function (l) { return l.trim(); }) && !nextIsHead(lines, i + 1)) {
            out.push(closed.line);
            out.push.apply(out, closed.pending);
            out.push(line);
            outer = closed.fence;
            inner = 0;
            closed = null;
            continue;
          }
          outer = m[1]; inner = 0; found = true; closed = null;
          continue;
        }
        if (!found) out.push(line);
        else if (closed) closed.pending.push(line);
        continue;
      }
      if (m && m[1][0] === outer[0]) {
        if (m[2]) inner++;
        else if (inner > 0) inner--;
        else if (m[1].length >= outer.length) { closed = { fence: outer, line: line, pending: [] }; outer = null; continue; }
      }
      out.push(line);
    }
    if (!found) return t;
    return out.join('\n');
  }

  function isMeta(line) {
    var m = line.match(META_RE);
    return !!(m && Object.prototype.hasOwnProperty.call(META, m[1].trim()));
  }

  /** ブロックに分ける。始まりは「## 」の行のうち、次の空でない行がメタ行か ### 質問 のもの */
  function splitBlocks(text) {
    var lines = unwrap(text).split('\n');
    var starts = [], i, j;
    for (i = 0; i < lines.length; i++) {
      if (!HEAD_RE.test(lines[i]) || /^\s*###/.test(lines[i])) continue;
      j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j < lines.length && (isMeta(lines[j]) || SECTION_RE.test(lines[j]))) starts.push(i);
    }
    return starts.map(function (s, n) {
      var end = n + 1 < starts.length ? starts[n + 1] : lines.length;
      return { line: s + 1, lines: lines.slice(s, end) };
    });
  }

  /** 1 ブロックを読む。{ ok, line, label, id, isNew, fields: { kind, status, source?, reason? }, question, answer, warnings } か { ok: false, line, label, error } */
  function readBlock(b) {
    var head = b.lines[0].match(HEAD_RE)[1];
    var id = normId(head);
    var fields = {}, warnings = [], section = null;
    var buf = { '質問': [], '回答': [] };
    b.lines.slice(1).forEach(function (line) {
      var sm = line.match(SECTION_RE);
      if (sm) { section = sm[1]; return; }
      if (section) { buf[section].push(line); return; }
      var m = line.match(META_RE);
      if (m && Object.prototype.hasOwnProperty.call(META, m[1].trim())) fields[META[m[1].trim()]] = m[2].trim();
    });
    var trim = function (arr) { return arr.join('\n').replace(/^\s*\n/, '').replace(/\s+$/, ''); };
    var question = trim(buf['質問']), answer = trim(buf['回答']);
    var label = id || head || b.line + ' 行目';
    if (!question || !answer) {
      return { ok: false, line: b.line, label: label, error: !question && !answer ? '「### 質問」と「### 回答」がありません' : !question ? '「### 質問」がありません' : '「### 回答」がありません' };
    }
    var st = normState(fields.status);
    if (!st.ok) warnings.push(fields.status ? '状態「' + st.raw + '」は決まった語（' + STATES.join(' / ') + '）のどれでもないので「' + FALLBACK + '」にしました' : '状態が無いので「' + FALLBACK + '」にしました');
    fields.status = st.state;
    var kd = normKind(fields.kind);
    if (!kd.ok) warnings.push(fields.kind ? '種類「' + kd.raw + '」は決まった語のどれでもないので「' + OTHER + '」にしました' : '種類が無いので「' + OTHER + '」にしました');
    fields.kind = kd.kind;
    return { ok: true, line: b.line, label: label, id: id, isNew: !id, fields: fields, question: question, answer: answer, warnings: warnings };
  }

  /** 質問の照合キー。全角半角・大小・空白・句読点・括弧の違いは同じとみなす（似ているだけの文は別物） */
  function qkey(s) {
    return String(s || '').normalize('NFKC').toLowerCase().replace(/\*\*|`/g, '').replace(/[\s?？。、．.,，!！「」『』()（）\[\]【】:：;；・"'”“’‘]/g, '');
  }

  /** 貼った文全体を読む。{ ok: [ブロック], bad: [{ line, label, error }] } */
  function read(text) {
    var blocks = splitBlocks(text).map(readBlock);
    return { ok: blocks.filter(function (b) { return b.ok; }), bad: blocks.filter(function (b) { return !b.ok; }) };
  }

  var api = {
    KINDS: KINDS, OTHER: OTHER, STATES: STATES, FALLBACK: FALLBACK, KIND_ALIAS: KIND_ALIAS, STATE_ALIAS: STATE_ALIAS, META: META,
    norm: norm, normState: normState, normKind: normKind, normId: normId, pad3: pad3, unwrap: unwrap, splitBlocks: splitBlocks, readBlock: readBlock, read: read, qkey: qkey
  };
  g.QbQaParse = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
