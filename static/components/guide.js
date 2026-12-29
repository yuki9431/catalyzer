// 使い方ガイド。初回だけホームに出す案内(GuideCard)と、「その他」から開く説明(GuideView)
import { html, useEffect, useState } from '../htm-preact-standalone.js';
import { guideSeen, markGuideSeen } from '../lib/guide.js';
import { Panel } from './ui.js';

var SECTIONS = [
  { title: 'ホーム', items: [
    ['前回との比較', '最後に遊んだ日の成績を、その前に遊んだ日と並べます。日付は朝5時で切り替わります。'],
    ['勝率アップミッション', '戦績から、勝率が上がる見込みの大きい目標を出します。「このミッションに挑戦」を押すと、その後の試合で達成した数を数えます。'],
  ] },
  { title: 'レポート', items: [
    ['絞り込み', '画面上部の期間（最初は「全期間」）・「機体・形式」と、「全体・勝利・敗北」の切り替えで、集計する試合を絞ります。'],
    ['タブ', '総合・立ち回り・覚醒・相性・時間帯の5つです。タブの下の数字は、そのタブの要約です。'],
  ] },
  { title: '試合一覧', items: [
    ['試合を探す', '機体や試合の展開、階級などの条件で試合を絞り込みます。行を押すと、覚醒や被撃墜の時刻が分かる試合詳細を開きます。'],
  ] },
  { title: 'メモ', items: [
    ['対策や反省を書く', '試合詳細やホームからも書けます。ピン留めしたメモはホームに出ます。「ログイン状態を保持する」でログインすると使えます。'],
  ] },
  { title: '新しい戦績を取り込む', items: [
    ['再分析', 'ガンダムモバイルから新しい戦績を取得して分析し直します。「その他」にあり、幅の広い画面では上部にも出ます。ホーム画面に追加したアプリでは、ホーム・レポート・試合一覧を下に引いても始まります。'],
    ['自動更新', '新しい戦績を自動で取り込みます（10:00〜翌1:00）。アプリを開いてから約10分で休み、開き直すと再開します。始めるには、ログイン状態の保持と、「その他」の設定で合言葉の入力が必要です。'],
    ['試合データを取得し直す', '保存済みの試合をサーバーから読み込み直します。表示がおかしいときに使います。ログイン状態の保持が必要です。'],
  ] },
  { title: 'その他', items: [
    ['総合戦歴', 'ガンダムモバイルの通算戦績と通算記録を見られます。'],
    ['レポート出力', '集計を文章と表にまとめ、AI に相談するときなどに渡せます。'],
  ] },
];

export function GuideView() {
  useEffect(markGuideSeen, []);
  return html`<div class="tabpane" data-ui="guide">
    <h1 class="guide-title">使い方</h1>
    ${SECTIONS.map(function (s) {
      return html`<${Panel} title=${s.title}>
        <dl class="guide-list">${s.items.map(function (i) { return html`<div><dt>${i[0]}</dt><dd>${i[1]}</dd></div>`; })}</dl>
      <//>`;
    })}
  </div>`;
}

export function GuideCard({ onOpen }) {
  var ref = useState(guideSeen);
  var seen = ref[0], setSeen = ref[1];
  if (seen) return null;
  function close() { markGuideSeen(); setSeen(true); }
  return html`<section class="more-confirm guide-card" data-ui="guide-card" aria-label="使い方の案内">
    <p>画面の見方と使い方をまとめました。「その他」からいつでも見返せます。</p>
    <div class="more-confirm-actions">
      <button type="button" class="more-confirm-ok" onClick=${function () { close(); onOpen(); }}>使い方を見る</button>
      <button type="button" class="more-confirm-cancel" onClick=${close}>閉じる</button>
    </div>
  </section>`;
}
