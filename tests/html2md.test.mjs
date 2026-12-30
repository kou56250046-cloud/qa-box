// js/html2md.js: html → md（AC-16〜AC-18）。html はテストの中で組むダミー
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
globalThis.QbUtil = require('../js/util.js');
const H = require('../js/html2md.js');

const meta = { name: '手順.html', rel: '05_運用\\手順.html', mtime: new Date(2026, 11, 1, 9, 0).getTime(), now: new Date(2026, 11, 29, 10, 15) };
const enc = (s) => new TextEncoder().encode(s);
const md = (html) => H.toMd(typeof html === 'string' ? enc(html) : html, meta).text;
/** 先頭（6 行と空の行）を除いた本文 */
const body = (html) => md(html).split('\n').slice(7).join('\n').trim();
// Shift_JIS のバイト: あいう = 82A0 82A2 82A4、日本 = 93FA 967B
const SJIS_AIU = [0x82, 0xA0, 0x82, 0xA2, 0x82, 0xA4];
const SJIS_NIHON = [0x93, 0xFA, 0x96, 0x7B];
const bytes = (...parts) => new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...enc(p)] : p)));

test('先頭の行と title', () => {
  const lines = md('<html><head><title>運用 &amp; 手順</title><style>p{color:red}</style></head><body><p>本文</p></body></html>').split('\n');
  assert.deepEqual(lines.slice(0, 6), [
    '# 資料: 手順.html', '',
    '- 元の場所: 05_運用\\手順.html',
    '- 元の更新: 2026-12-01 09:00',
    '- 変換: 2026-12-29 10:15',
    '- 形式: HTML（運用 & 手順）'
  ]);
  assert.equal(lines.slice(7).join('\n').trim(), '本文');
  assert.ok(md('<p>x</p>').includes('- 形式: HTML（タイトルなし）'));
});

test('文字コード: UTF-8（BOM あり・なし）・meta の Shift_JIS・meta の無い Shift_JIS・知らない名前', () => {
  assert.equal(body('<p>日本語</p>'), '日本語');
  assert.equal(body(bytes([0xEF, 0xBB, 0xBF], '<p>日本語</p>')), '日本語');
  assert.equal(body(bytes('<meta charset="shift_jis"><p>', SJIS_AIU, '</p>')), 'あいう');
  assert.equal(body(bytes('<meta http-equiv="Content-Type" content="text/html; charset=Shift_JIS"><p>', SJIS_NIHON, '</p>')), '日本');
  assert.equal(body(bytes('<p>', SJIS_AIU, SJIS_NIHON, '</p>')), 'あいう日本', 'meta が無く UTF-8 として壊れていれば Shift_JIS');
  assert.throws(() => md(bytes('<meta charset="x-unknown"><p>a</p>')), { message: '文字コードが読めません: x-unknown' });
});

test('見出しは 1 段下げる', () => {
  assert.equal(body('<h1>大</h1><h2>中</h2><h3>小</h3><h4>四</h4><h5>五</h5><h6>六</h6>'),
    '## 大\n\n### 中\n\n#### 小\n\n##### 四\n\n###### 五\n\n###### 六');
});

test('段落・改行・入れ子の箇条・番号つき', () => {
  assert.equal(body('<p>1行目<br>2行目\n   続き</p><p># 見出しではない</p>'), '1行目\n2行目 続き\n\n　# 見出しではない');
  assert.equal(body('<ul><li>a<ul><li>a1<ol><li>x<li>y</ol></li><li>a2</ul></li><li>b</li></ul>'),
    '- a\n  - a1\n    1. x\n    1. y\n  - a2\n- b');
});

test('表: th のある表・無い表・colspan（長いセルも表のまま）', () => {
  assert.equal(body('<table><thead><tr><th>ID</th><th>名前</th></tr></thead><tbody><tr><td>1</td><td>a|b</td></tr></tbody></table>'),
    '| ID | 名前 |\n|---|---|\n| 1 | a\\|b |');
  const long = 'あ'.repeat(60);
  assert.equal(body(`<table><tr><td>見出し1<td>見出し2<td>3<tr><td colspan="2">${long}<td>z</table>`),
    `| 見出し1 | 見出し2 | 3 |\n|---|---|---|\n| ${long} |  | z |`);
});

test('pre はそのまま ``` で囲む', () => {
  assert.equal(body('<pre>\nif (a &lt; b) {\n  x();\n}\n</pre>'), '```\nif (a < b) {\n  x();\n}\n```');
  assert.equal(body('<pre>a ``` b</pre>'), '````\na ``` b\n````');
});

test('リンクの URL（http・https だけ）と画像の alt', () => {
  assert.equal(body('<p><a href="https://example.com/a">手順書</a> と <a href="javascript:alert(1)">押す</a> と <a href="/x">中</a></p>'),
    '手順書（https://example.com/a） と 押す と 中');
  assert.equal(body('<p><a href="http://e.com">http://e.com</a></p>'), 'http://e.com');
  assert.equal(body('<p>図: <img src="a.png" alt="構成図"><img src="b.png"></p>'), '図: ［画像: 構成図］');
});

test('捨てるもの: script・style・コメント・フォームの部品', () => {
  const t = body('<p>前</p><script>var x = "<p>出ない</p>";</script><style>.a{}</style><!-- 消す --><noscript>出ない</noscript>' +
    '<form><input value="入力"><button>押す</button><select><option>選択</option></select><textarea>書く</textarea></form><p>後</p>');
  assert.equal(t, '前\n\n後');
});

test('閉じ忘れた p・li で崩れない', () => {
  assert.equal(body('<p>一<p>二<div>三</div><ul><li>a<li>b</ul><p>四'), '一\n\n二\n\n三\n\n- a\n- b\n\n四');
});

test('文字参照が戻る（数値参照・知らない名前はそのまま）', () => {
  assert.equal(body('<p>&lt;a&gt; &amp; &quot;q&quot; &#39;s&#39; &#12354;&#x3044; A&nbsp;B &copy;</p>'), '<a> & "q" \'s\' あい A B &copy;');
  assert.equal(H.unent('&#0;&#xD800;'), String.fromCharCode(0xFFFD, 0xFFFD));
});

test('</head> を省いた html・インラインの要素に囲まれた見出しと表', () => {
  assert.equal(body('<html><head><meta charset="utf-8"><title>T</title><body><p>本文</p></body></html>'), '本文');
  assert.equal(body('<head><title>T</title>本文だけ'), '本文だけ');
  assert.equal(body('<body><font size=2><h2>仕様</h2><table><tr><td>a</td><td>b</td></tr></table></font></body>'),
    '### 仕様\n\n| a | b |\n|---|---|');
  assert.equal(body('<p><b>太字</b>と<span>文字</span></p>'), '太字と文字', 'ブロックを含まないインラインは今までどおり');
});

test('大きすぎる入力で固まらない: 深い入れ子・閉じない < ・膨らむ表', () => {
  const t0 = Date.now();
  assert.equal(body('<div>'.repeat(20000) + 'x'), 'x');
  body('<ul><li>'.repeat(20000) + 'x');
  body('<a'.repeat(200000));
  body('</a'.repeat(200000));
  const r = H.toMd(enc('<table><tr>' + '<td>'.repeat(2000) + '<tr><td>'.repeat(2000)), meta);
  assert.ok(r.chars < 1000000, String(r.chars));
  assert.ok(r.text.includes('表が大きすぎる'));
  assert.ok(Date.now() - t0 < 5000, (Date.now() - t0) + 'ms');
  assert.equal(body('<p>a < b と 1<2 の <b>太字</b></p>'), 'a < b と 1<2 の 太字', '文字の < はそのまま');
});
