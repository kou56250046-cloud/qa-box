/*
 * Excel（xlsx・xlsm）→ md。読み取りは vendor/xlsx.js（MsgXlsx）。シートごとに表か 1 行＝1 ブロックにする。
 * 仕様: .claude/specs/qa-box-convert/ の AC-11〜AC-15
 */
(function (g) {
  'use strict';

  var U = g.QbUtil || (typeof require === 'function' ? require('./util.js') : null);

  var TABLE_COLS = 8;     // 表にする列の数の上限
  var TABLE_CELL = 40;    // 表にするセルの字数の上限（Array.from で数える）
  var MSG_CFB = 'パスワード付きか古い形式の Excel です';
  var MSG_BROKEN = 'ファイルが壊れているか、xlsx ではありません';
  var CUT_NOTE = '（ここまで。以降の行・列は省いた）';
  var CUT_BIG = '（ここまで。md が大きすぎるので、以降の行とシートは省いた）';

  /** 先頭 4 バイトが D0 CF 11 E0（CFB。パスワード付きの xlsx と古い xls がこの形） */
  function isCfb(bytes) {
    return !!bytes && bytes.length >= 4 && bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0;
  }

  function filled(v) { return U.one(v) !== ''; }

  /**
   * 1 シート → md の行の配列（見出しの行は含まない）。budget.left（残りの字数）を減らし、尽きたらそこで切る
   */
  function sheetLines(s, budget) {
    budget = budget || { left: Infinity };
    var out = [];
    function add(line) {
      if (budget.cut) return false;
      budget.left -= line.length + 1;
      if (budget.left < 0) { budget.cut = true; return false; }
      out.push(line);
      return true;
    }
    var rows = s.rows || [];
    var top = -1, bottom = -1, width = 0;
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r] || [];
      for (var c = row.length - 1; c >= 0; c--) {
        if (filled(row[c])) {
          if (top < 0) top = r;
          bottom = r;
          if (c + 1 > width) width = c + 1;
          break;
        }
      }
    }
    if (top < 0) {
      out.push('（空）');
      if (s.truncated) out.push('', CUT_NOTE);
      return out;
    }
    function at(r, c) { return U.one((rows[r] || [])[c]); }
    var heads = [];
    for (var hc = 0; hc < width; hc++) heads.push(at(top, hc) || ('列' + U.colLetter(hc)));
    var data = [];
    for (var dr = top + 1; dr <= bottom; dr++) {
      for (var k = 0; k < width; k++) { if (at(dr, k) !== '') { data.push(dr); break; } }
    }

    // 表か: 列が 8 以下で、範囲のどのセルも 40 字以下。見出しの行だけのシートは表にする
    var table = width <= TABLE_COLS || !data.length;
    if (table && data.length) {
      for (var tr = top; tr <= bottom && table; tr++) {
        for (var tc = 0; tc < width; tc++) { if (U.len(at(tr, tc)) > TABLE_CELL) { table = false; break; } }
      }
    }

    if (table) {
      out.push('| ' + heads.map(U.cell).join(' | ') + ' |');
      out.push('|' + heads.map(function () { return '---|'; }).join(''));
      for (var di = 0; di < data.length; di++) {
        var cells = [];
        for (var c2 = 0; c2 < width; c2++) cells.push(U.cell(at(data[di], c2)));
        if (!add('| ' + cells.join(' | ') + ' |')) break;
      }
    } else {
      for (var bi = 0; bi < data.length && !budget.cut; bi++) {
        var br = data[bi];
        if (bi) out.push('');
        add('### ' + (br + 1) + '行目');   // br は 0 始まりの Excel の行
        for (var c3 = 0; c3 < width && !budget.cut; c3++) {
          var v = at(br, c3);
          if (v !== '') add('- ' + heads[c3] + ': ' + U.safe(v));
        }
      }
    }
    if (budget.cut) out.push('', CUT_BIG);
    else if (s.truncated) out.push('', CUT_NOTE);
    return out;
  }

  /**
   * MsgXlsx.read の結果 → md
   * @param {{sheets:{name:string, rows:string[][], truncated:boolean, hidden:boolean}[]}} result
   * @param {{name:string, rel:string, mtime:number, now:number|Date}} meta
   * @returns {{ text:string, chars:number, sheets:number, hiddenSheets:number, over:boolean }}
   */
  function toMd(result, meta) {
    var all = (result && result.sheets) || [];
    var shown = all.filter(function (s) { return !s.hidden; });
    var hidden = all.length - shown.length;
    var format = 'Excel（シート ' + shown.length + (hidden ? '。非表示のシート ' + hidden + ' は除いた' : '') + '）';
    var parts = [U.mdHead(meta, format)];
    var budget = { left: U.OUT_LIMIT };
    shown.forEach(function (s) {
      if (budget.cut) return;   // 字数が尽きたら、以降のシートは入れない（CUT_BIG の注記で知らせる）
      parts.push('\n## シート: ' + U.one(s.name) + '\n\n' + sheetLines(s, budget).join('\n') + '\n');
    });
    var text = parts.join('');
    var chars = U.len(text);
    return { text: text, chars: chars, sheets: shown.length, hiddenSheets: hidden, over: chars > U.CHAR_LIMIT };
  }

  // ---------- 読む前の検査（同じシートを何度も指す xlsx で、展開がその数だけ走ってメモリが尽きないように） ----------

  var SMALL_MAX = 4 * 1024 * 1024;   // workbook.xml・rels を展開する上限
  var SHEETS_MAX = 1000;

  function u16(b, p) { return b[p] | (b[p + 1] << 8); }

  /** zip の 1 項目を文字にする（SMALL_MAX を超えたら投げる） */
  async function entryText(bytes, e) {
    if (!e || e.usize > SMALL_MAX) throw new Error('too big');
    var start = e.local + 30 + u16(bytes, e.local + 26) + u16(bytes, e.local + 28);
    var data = bytes.subarray(start, start + e.csize);
    if (e.method === 0) return new TextDecoder('utf-8').decode(data);
    if (e.method !== 8) throw new Error('method');
    var reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    var chunks = [], total = 0;
    for (;;) {
      var r = await reader.read();
      if (r.done) break;
      total += r.value.length;
      if (total > SMALL_MAX) { try { await reader.cancel(); } catch (x) { /* 止めるだけ */ } throw new Error('too big'); }
      chunks.push(r.value);
    }
    return new TextDecoder('utf-8').decode(await new Blob(chunks).arrayBuffer());
  }

  /** シートの参照が多すぎないか・同じシートを 2 回以上指していないか。問題があれば投げる */
  async function checkSheets(bytes) {
    var zip = g.MsgXlsx.listZip(bytes);
    var has = function (k) { return Object.prototype.hasOwnProperty.call(zip, k) ? zip[k] : null; };
    var wb = await entryText(bytes, has('xl/workbook.xml'));
    var rels = has('xl/_rels/workbook.xml.rels') ? await entryText(bytes, has('xl/_rels/workbook.xml.rels')) : '';
    var target = Object.create(null), m;
    var relRe = /<Relationship\b[^>]*>/g;
    while ((m = relRe.exec(rels))) {
      var id = /\bId="([^"]*)"/.exec(m[0]), t = /\bTarget="([^"]*)"/.exec(m[0]);
      if (id && t) target[id[1]] = t[1].replace(/^\//, '').replace(/^xl\//, '').toLowerCase();
    }
    var seen = Object.create(null), n = 0;
    var shRe = /<sheet\b[^>]*>/g;
    while ((m = shRe.exec(wb))) {
      if (++n > SHEETS_MAX) throw new Error('sheets');
      var rid = /\br:id="([^"]*)"/.exec(m[0]);
      var path = rid ? target[rid[1]] : null;
      if (path == null) continue;
      if (seen[path]) throw new Error('dup');
      seen[path] = true;
    }
  }

  /** バイト列 → md。失敗は画面に出す文の Error で返す */
  function convert(bytes, meta) {
    if (isCfb(bytes)) return Promise.reject(new Error(MSG_CFB));
    var X = g.MsgXlsx;
    return Promise.resolve().then(function () { return checkSheets(bytes); }).then(function () { return X.read(bytes); })
      .then(function (result) { return toMd(result, meta); }, function () { throw new Error(MSG_BROKEN); });
  }

  var api = { toMd: toMd, convert: convert, isCfb: isCfb, sheetLines: sheetLines, MSG_CFB: MSG_CFB, MSG_BROKEN: MSG_BROKEN, CUT_NOTE: CUT_NOTE, CUT_BIG: CUT_BIG };
  g.QbXlsx2md = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
