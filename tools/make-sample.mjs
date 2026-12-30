// 実機の確認用のダミーの案件フォルダを作る。中身はすべて架空。
// 使い方: node tools/make-sample.mjs <フォルダ>   （無いか空のフォルダだけ。既にファイルがあれば止める）
import fs from 'node:fs';
import path from 'node:path';
import { makeXlsx } from '../tests/zip.mjs';

const out = process.argv[2];
if (!out) { console.error('使い方: node tools/make-sample.mjs <フォルダ>'); process.exit(1); }
if (fs.existsSync(out) && fs.readdirSync(out).length) { console.error('空でないフォルダには作りません: ' + out); process.exit(1); }

const put = (rel, data) => {
  const p = path.join(out, ...rel.split('/'));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
};

// 表になるシート（8 列以下・40 字以下）と、ブロックになるシート（長い文）
const long = '架空の課題の内容です。'.repeat(6);
put('03_設計/仕様一覧.xlsx', makeXlsx([
  { name: '画面一覧', rows: [['画面ID', '画面名', '担当'], ['G-01', 'ログイン', '架空 太郎'], ['G-02', '一覧', '架空 花子']] },
  { name: '課題', rows: [['ID', '内容', '状態'], ['ISS-001', long, '対応中'], ['ISS-002', '短い課題', '完了']] },
  { name: '作業用', hidden: true, rows: [['非表示のシート']] }
]));
put('00_管理/体制図.xlsx', makeXlsx([{ name: '体制', rows: [['役割', '名前'], ['PM', '架空 太郎']] }]));
put('03_設計/運用手順.html', '<!doctype html><html><head><meta charset="utf-8"><title>運用手順（架空）</title></head><body>' +
  '<h1>運用手順</h1><p>毎朝 9 時にバッチの結果を確かめる。</p><ul><li>失敗したら<ul><li>ログを見る</li><li>再実行する</li></ul></li></ul>' +
  '<table><tr><th>項目</th><th>値</th></tr><tr><td>時刻</td><td>9:00</td></tr></table></body></html>');
// そのまま入れる資料（中身は形だけ）
put('06_受領資料/要件定義書.pdf', '%PDF-1.4\n% 架空のダミー\n');
put('06_受領資料/メモ.txt', '架空のメモ\n');
// 探さないもの
put('99_アーカイブ/古い一覧.xlsx', makeXlsx([{ name: 'x', rows: [['古い']] }]));
put('03_設計/_下書き/案.xlsx', makeXlsx([{ name: 'x', rows: [['下書き']] }]));
put('06_受領資料/図.png', Buffer.from([0x89, 0x50, 0x4E, 0x47]));
console.log('作りました: ' + path.resolve(out));
