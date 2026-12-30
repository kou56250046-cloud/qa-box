// 配る HTML 1 枚（index.html）を作る。src/page.html に src/style.css と vendor・js を埋め込む。
//
//   node build.mjs [--out FILE]
//
// 開いた PC では Node もネットワークも要らない。Node は開発（組み立てとテスト）にだけ使う。
// 下敷き: bunsekiya-manage/qa-box/build.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(fileURLToPath(import.meta.url));
const JS_MARK = '/*__JS__*/';
const CSS_MARK = '/*__CSS__*/';
// 読み込み順。app.js は最後
export const JS_FILES = ['vendor/xlsx.js', 'js/util.js', 'js/scan.js', 'js/xlsx2md.js', 'js/html2md.js', 'js/sources.js', 'js/store.js', 'js/md.js', 'js/qaparse.js', 'js/qa.js', 'js/ui-qa.js', 'js/app.js'];
// 要件（requirements.md の制約）の CSP。page.html の meta と同じでなければ止める
export const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; font-src 'none'; form-action 'none'";

// 外へ出ていく API・文字を HTML として読む API・文字を実行する API
const BAD = [
  [/\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts)\s*\(/, '通信 API'],
  [/\bnew\s+(XMLHttpRequest|WebSocket|EventSource|Worker|SharedWorker)\b/, '通信・別スレッドの API'],
  [/\bwindow\.open\s*\(/, 'window.open'],
  [/\.(innerHTML|outerHTML)\b|\binsertAdjacentHTML\s*\(|\bdocument\.write\s*\(/, 'HTML として書き込む API'],
  [/\beval\s*\(|\bFunction\s*\(|\bset(Timeout|Interval)\s*\(\s*['"`]|\bimport\s*\(/, '文字を実行する API'],
  [/(^|[^.\w$])open\s*\(|\blocation\b/, '画面の移動（CSP で止まらない外への持ち出しの経路）'],
  [/createElement\s*\(\s*['"](script|iframe|object|embed)/i, 'script などの要素を足す'],
  [/\b(setHTMLUnsafe|createContextualFragment|srcdoc)\b/, 'HTML として書き込む API']
];

/** 1 つの JS を検査する。だめなら理由を投げる */
export function checkJs(name, js) {
  if (js.toLowerCase().includes('</script')) throw new Error(`${name} に </script が含まれていて埋め込めません`);
  if (/[\uFEFF\u2028\u2029]/.test(js)) throw new Error(`${name} に見えない文字（U+FEFF・U+2028・U+2029）があります。\\uXXXX に直してください`);
  for (const [re, what] of BAD) {
    const m = js.match(re);
    if (m) throw new Error(`${name} が ${what}（${m[0].trim()}）を使っています`);
  }
}

/**
 * @param {string} out 書き出す先
 * @param {{ extraJs?: string }} [opts] extraJs はテストで検査を確かめるための追加の JS
 * @returns {string} 作った HTML
 */
export function build(out, opts) {
  opts = opts || {};
  let html = fs.readFileSync(path.join(ROOT, 'src', 'page.html'), 'utf8');
  if (!html.includes(JS_MARK) || !html.includes(CSS_MARK)) throw new Error(`page.html に ${JS_MARK} か ${CSS_MARK} がありません`);
  const m = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/);
  if (!m || m[1] !== CSP) throw new Error('page.html の CSP が要件と違います');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'style.css'), 'utf8');
  if (css.toLowerCase().includes('</style')) throw new Error('style.css に </style が含まれています');
  const parts = [];
  for (const rel of JS_FILES) {
    const p = path.join(ROOT, rel);
    if (!fs.existsSync(p)) continue; // 作りかけのうちは、無いファイルを飛ばす
    const js = fs.readFileSync(p, 'utf8');
    checkJs(rel, js);
    parts.push(`// ---- ${rel} ----\n${js}`);
  }
  if (opts.extraJs != null) { checkJs('extra', opts.extraJs); parts.push(opts.extraJs); }
  html = html.replace(CSS_MARK, () => css).replace(JS_MARK, () => parts.join('\n'));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = `${out}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, html, 'utf8');
    fs.renameSync(tmp, out);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return html;
}

// 入口ページ（GitHub Pages）の CSP。JS を持たない
export const LANDING_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'";

/** JS を持たない配布用のページ（入口・ガイド）を検査する。だめなら理由を投げる。name は知らせに使う名前 */
export function checkLanding(html, name) {
  name = name || 'landing.html';
  const m = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/);
  if (!m || m[1] !== LANDING_CSP) throw new Error(`${name} の CSP が要件と違います`);
  if (/<script\b/i.test(html)) throw new Error(`${name} に script があります`);
  if (/<(iframe|object|embed|form|link)\b/i.test(html)) throw new Error(`${name} に外を読み込む要素があります`);
  if (/(https?:)?\/\/[\w.-]/i.test(html.replace(/<!--[\s\S]*?-->/g, ''))) throw new Error(`${name} に外の URL があります`);
  if (/\bon[a-z]+\s*=/i.test(html)) throw new Error(`${name} にイベントの属性があります`);
}

/**
 * GitHub Pages 用に dir へ index.html（入口）・guide.html（使い方と仕組み）・qa-box.html（ツール本体）を書く
 * @returns {{ tool: string, landing: string, guide: string }}
 */
export function buildPages(dir) {
  const landing = fs.readFileSync(path.join(ROOT, 'src', 'landing.html'), 'utf8');
  checkLanding(landing, 'landing.html');
  const guide = fs.readFileSync(path.join(ROOT, 'src', 'guide.html'), 'utf8');
  checkLanding(guide, 'guide.html');
  const tool = build(path.join(dir, 'qa-box.html'));
  fs.writeFileSync(path.join(dir, 'index.html'), landing, 'utf8');
  fs.writeFileSync(path.join(dir, 'guide.html'), guide, 'utf8');
  return { tool, landing, guide };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--pages')) {
    const dir = path.join(ROOT, 'docs');
    const r = buildPages(dir);
    console.log(`docs/qa-box.html（${Math.round(Buffer.byteLength(r.tool) / 1024)} KB）と docs/index.html（入口）・docs/guide.html（使い方と仕組み）を作りました`);
  } else {
    const i = process.argv.indexOf('--out');
    const out = path.resolve(i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : path.join(ROOT, 'index.html'));
    const html = build(out);
    console.log(`${path.relative(process.cwd(), out) || out} を作りました（${Math.round(Buffer.byteLength(html) / 1024)} KB）`);
  }
}
