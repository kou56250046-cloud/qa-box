/*
 * Markdown → 構造 → DOM。NotebookLM の回答に出る範囲（見出し・段落・表・入れ子の箇条書き・チェック・引用・コード・区切り線）。
 * 旧 qa-box（bunsekiya-manage/qa-box/src/js/md.js）の写し。DOM は createElement / textContent で組む（貼られた文字を HTML として読まない）。
 * parse は Node のテストからも読める。render は画面だけ。差し込み口は hooks.text（関係する ID を目立たせる）だけ。
 */
(function (g) {
  'use strict';

  var RE = {
    fence: /^\s*(```|~~~)\s*([\w-]*)\s*$/,
    heading: /^(#{1,6})\s+(.*)$/,   // 末尾の # と空白は headText で落とす（正規表現で落とすと空白の続く行で後戻りが爆発する）
    tableRow: /^\s*\|.*\|\s*$/,
    tableSep: /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/,
    list: /^(\s*)([-*+]|\d+[.)])\s+(.*)$/,
    quote: /^\s*>\s?(.*)$/,
    hr: /^\s*([-*_])(\s*\1){2,}\s*$/
  };
  var MAX_COLS = 200;   // 表の列の上限（描くときに切る）
  var MAX_ROWS = 500;   // 表の行の上限（描くときに切る）
  var MAX_DEPTH = 20;   // 箇条書きの入れ子の上限（それより深い項目はこの深さに並べる）

  /** 見出しの文: 末尾の空白と閉じの # を文字列の操作で落とす */
  function headText(s) {
    var t = s.trimEnd();
    var k = t.length;
    while (k > 0 && t[k - 1] === '#') k--;
    return t.slice(0, k).trimEnd();
  }

  function splitRow(line) {
    var s = line.trim().replace(/^\|/, '').replace(/\|$/, '');
    var cells = [], cur = '';
    for (var i = 0; i < s.length; i++) {
      if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
      if (s[i] === '|') { cells.push(cur.trim()); cur = ''; continue; }
      cur += s[i];
    }
    cells.push(cur.trim());
    return cells;
  }

  function isTableStart(lines, i) { return RE.tableRow.test(lines[i]) && i + 1 < lines.length && RE.tableSep.test(lines[i + 1]); }

  /** 戻り値: [{ type, line, end, ... }]。line は 1 始まりの開始行 */
  function parse(src) {
    var lines = String(src == null ? '' : src).replace(/\r\n?/g, '\n').split('\n');
    var blocks = [];
    var i = 0, m;
    while (i < lines.length) {
      var line = lines[i];
      var start = i + 1;
      var buf;
      if ((m = line.match(RE.fence))) {
        var mark = m[1];
        buf = [];
        i++;
        while (i < lines.length && lines[i].trim().indexOf(mark) !== 0) buf.push(lines[i++]);
        i++;
        blocks.push({ type: 'code', lang: m[2].toLowerCase(), text: buf.join('\n'), line: start, end: i });
        continue;
      }
      if ((m = line.match(RE.heading))) {
        blocks.push({ type: 'heading', level: m[1].length, text: headText(m[2]), line: start, end: start });
        i++;
        continue;
      }
      if (isTableStart(lines, i)) {
        var head = splitRow(line);
        var align = splitRow(lines[i + 1]).map(function (c) { return /^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : ''; });
        i += 2;
        var rows = [];
        while (i < lines.length && RE.tableRow.test(lines[i])) rows.push(splitRow(lines[i++]));
        blocks.push({ type: 'table', head: head, align: align, rows: rows, line: start, end: i });
        continue;
      }
      if (RE.list.test(line)) {
        var items = [];
        while (i < lines.length) {
          var l = lines[i];
          var lm = l.match(RE.list);
          if (lm) {
            var text = lm[3], check = null;
            var cb = text.match(/^\[( |x|X)\]\s*/);
            if (cb) { check = cb[1] !== ' '; text = text.slice(cb[0].length); }
            items.push({ indent: lm[1].replace(/\t/g, '    ').length, ordered: /\d/.test(lm[2]), num: parseInt(lm[2], 10) || null, text: text, check: check, line: i + 1 });
            i++;
            continue;
          }
          // 箇条書きの続きの行（字下げされた文）は直前の項目につなげる
          if (l.trim() && /^\s{2,}/.test(l) && items.length) { items[items.length - 1].text += '\n' + l.trim(); i++; continue; }
          break;
        }
        blocks.push({ type: 'list', items: nest(items), line: start, end: i });
        continue;
      }
      if (RE.quote.test(line)) {
        buf = [];
        while (i < lines.length && RE.quote.test(lines[i])) buf.push(lines[i++].match(RE.quote)[1]);
        blocks.push({ type: 'quote', text: buf.join('\n'), line: start, end: i });
        continue;
      }
      if (RE.hr.test(line)) { blocks.push({ type: 'hr', line: start, end: start }); i++; continue; }
      if (!line.trim()) { i++; continue; }
      buf = [];
      while (i < lines.length && lines[i].trim() && !RE.fence.test(lines[i]) && !RE.heading.test(lines[i]) && !RE.list.test(lines[i]) && !RE.quote.test(lines[i]) && !isTableStart(lines, i)) buf.push(lines[i++]);
      blocks.push({ type: 'para', text: buf.join('\n'), line: start, end: i });
    }
    return blocks;
  }

  /** 字下げの深さで入れ子にする。{ text, check, ordered, num, line, children: [] } */
  function nest(flat) {
    var root = { children: [], indent: -1 };
    var stack = [root];
    flat.forEach(function (it) {
      var node = { indent: it.indent, ordered: it.ordered, num: it.num, text: it.text, check: it.check, line: it.line, children: [] };
      while (stack.length > 1 && (it.indent <= stack[stack.length - 1].indent || stack.length > MAX_DEPTH)) stack.pop();
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    });
    return root.children;
  }

  // ---------- 描画（画面だけ） ----------
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // 行内: **太字**・`コード`・表の中の <br>
  var INLINE_SRC = '(\\*\\*[^*]+\\*\\*|`[^`]+`|<br\\s*\\/?>)';
  function inline(text, parent, hooks) {
    String(text).split('\n').forEach(function (ln, li) {
      if (li) parent.appendChild(document.createElement('br'));
      ln.split(new RegExp(INLINE_SRC, 'gi')).forEach(function (part) {
        if (!part) return;
        if (/^<br\s*\/?>$/i.test(part)) parent.appendChild(document.createElement('br'));
        else if (/^\*\*[^*]+\*\*$/.test(part)) { var b = el('strong'); inline(part.slice(2, -2), b, hooks); parent.appendChild(b); }
        else if (/^`[^`]+`$/.test(part)) parent.appendChild(el('code', null, part.slice(1, -1)));
        else if (hooks && hooks.text) hooks.text(part, parent);
        else parent.appendChild(document.createTextNode(part));
      });
    });
    return parent;
  }

  // 見た目の長さ（半角は 0.55 字）
  function visW(s) {
    var w = 0, t = String(s).replace(/\*\*|`|\\\|/g, '');
    for (var i = 0; i < t.length; i++) w += t.charCodeAt(i) < 0x80 ? 0.55 : 1;
    return w;
  }
  var NUM_RE = /^[\s\-+*]*[\d,.]+\s*(%|円|万円|件|名|時間|日|分|秒)?[\s*]*$/;

  function tableDom(b, inl) {
    var n = b.head.length;
    b.rows.forEach(function (r) { if (r.length > n) n = r.length; });
    if (n > MAX_COLS) n = MAX_COLS;
    var numeric = [], colMin = [], c;
    for (c = 0; c < n; c++) {
      var allNum = b.rows.length > 0, w = 0;
      for (var k = 0; k < b.rows.length; k++) {
        var v = b.rows[k][c] || '';
        if (v && !NUM_RE.test(v)) allNum = false;
        var vw = visW(v);
        if (vw > w) w = vw;
      }
      numeric.push(allNum);
      // 列の最小幅（em）: いちばん長いセルの見た目の長さ。ただし 10 字まで（長い文の列だけが折り返す）
      colMin.push(Math.round(Math.min(10, w) * 10) / 10 + 0.3);
    }
    var align = function (c) { return b.align[c] || (numeric[c] ? 'right' : ''); };
    var t = el('table'), thead = el('thead'), tr = el('tr'), tbody = el('tbody');
    for (c = 0; c < n; c++) {
      var th = el('th'), hc = inl(b.head[c] || '', el('div', 'cell'));
      hc.style.minWidth = Math.max(colMin[c], Math.min(6, visW(b.head[c] || '')) + 0.3) + 'em';
      th.appendChild(hc);
      if (align(c)) th.style.textAlign = align(c);
      tr.appendChild(th);
    }
    thead.appendChild(tr);
    b.rows.slice(0, MAX_ROWS).forEach(function (r) {
      var row = el('tr');
      for (var c2 = 0; c2 < n; c2++) {
        var td = el('td'), cell = inl(r[c2] || '', el('div', 'cell'));
        cell.style.minWidth = colMin[c2] + 'em';
        td.appendChild(cell);
        if (align(c2)) td.style.textAlign = align(c2);
        row.appendChild(td);
      }
      tbody.appendChild(row);
    });
    t.appendChild(thead);
    t.appendChild(tbody);
    var wrap = el('div', 'tablewrap');
    wrap.appendChild(t);
    if (b.rows.length > MAX_ROWS) wrap.appendChild(el('p', 'muted small', '表が長いので ' + MAX_ROWS + ' 行まで出しています（残り ' + (b.rows.length - MAX_ROWS) + ' 行）'));
    return wrap;
  }

  /** md の文字（か parse の結果）を div.md にする */
  function render(src, hooks) {
    var blocks = Array.isArray(src) ? src : parse(src);
    var root = el('div', 'md');
    var inl = function (text, parent) { return inline(text, parent, hooks); };
    var listDom = function (items) {
      var ordered = items[0] && items[0].ordered;
      var list = el(ordered ? 'ol' : 'ul');
      if (ordered && items[0].num && items[0].num !== 1) list.start = items[0].num;
      items.forEach(function (it) {
        var li = el('li');
        if (it.check != null) { li.className = 'task'; li.appendChild(el('span', 'cb' + (it.check ? ' on' : ''), it.check ? '☑' : '☐')); }
        inl(it.text, li);
        if (it.children.length) li.appendChild(listDom(it.children));
        list.appendChild(li);
      });
      return list;
    };
    blocks.forEach(function (b) {
      var node = null;
      // 回答の見出しは h3 から（画面の節の h2・道具の h3 より下に置く）
      if (b.type === 'heading') node = inl(b.text, el('h' + Math.min(6, b.level + 2)));
      else if (b.type === 'para') node = inl(b.text, el('p'));
      else if (b.type === 'quote') node = inl(b.text, el('blockquote'));
      else if (b.type === 'hr') node = el('hr');
      else if (b.type === 'list') node = listDom(b.items);
      else if (b.type === 'code') { node = el('pre'); node.appendChild(el('code', null, b.text)); }
      else if (b.type === 'table') node = tableDom(b, inl);
      if (node) root.appendChild(node);
    });
    return root;
  }

  var api = { parse: parse, render: render, inline: inline, splitRow: splitRow };
  g.QbMd = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
