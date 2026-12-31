// 使い方ガイド。初回だけホームに出す案内(GuideCard)と、「その他」から開く説明(GuideView)
import { html, useEffect, useState } from '../htm-preact-standalone.js';
import { guideSeen, markGuideSeen } from '../lib/guide.js';
import { GUIDE_ANALYSES, GUIDE_IMPORT, GUIDE_LEAD, GUIDE_READING, GUIDE_SCREENS, GUIDE_STEPS } from '../lib/guide-text.js';
import { Panel } from './ui.js';

function Terms({ items }) {
  return html`<dl class="guide-list">${items.map(function (i) { return html`<div><dt>${i[0]}</dt><dd>${i[1]}</dd></div>`; })}</dl>`;
}

// 閉じていても「何が分かるか」は読める。押すと使い方と想定が開く
function Entry({ item }) {
  var rows = [['使い方', item.use], ['こんなときに', item.scene]];
  if (item.note) rows.push(['条件', item.note]);
  return html`<details data-ui="guide-entry">
    <summary>${item.title}<span class="guide-what">${item.what}</span></summary>
    <${Terms} items=${rows} />
  </details>`;
}

export function GuideView() {
  useEffect(markGuideSeen, []);
  return html`<div class="tabpane" data-ui="guide">
    <h1 class="guide-title">使い方</h1>
    <${Panel} title="このアプリでできること"><p class="guide-lead">${GUIDE_LEAD}</p></${Panel}>
    <${Panel} title="おすすめの使い方">
      <ol class="guide-steps">${GUIDE_STEPS.map(function (s) { return html`<li><strong>${s[0]}</strong><span>${s[1]}</span></li>`; })}</ol>
    </${Panel}>
    <${Panel} title="数字の読み方"><${Terms} items=${GUIDE_READING} /></${Panel}>
    <${Panel} title="画面と機能">${GUIDE_SCREENS.map(function (i) { return html`<${Entry} item=${i} />`; })}</${Panel}>
    <${Panel} title="レポートの分析">
      <p class="guide-lead">押すと、使い方と、どんなときに見るかを読めます。</p>
      ${GUIDE_ANALYSES.map(function (g) { return html`<h3>${g.group}</h3>${g.items.map(function (i) { return html`<${Entry} item=${i} />`; })}`; })}
    </${Panel}>
    <${Panel} title="戦績の取り込みと出力"><${Terms} items=${GUIDE_IMPORT} /></${Panel}>
  </div>`;
}

export function GuideCard({ onOpen }) {
  var ref = useState(guideSeen);
  var seen = ref[0], setSeen = ref[1];
  if (seen) return null;
  function close() { markGuideSeen(); setSeen(true); }
  return html`<section class="more-confirm guide-card" data-ui="guide-card" aria-label="使い方の案内">
    <p>おすすめの使い方と、それぞれの分析の見方をまとめました。「その他」からいつでも見返せます。</p>
    <div class="more-confirm-actions">
      <button type="button" class="more-confirm-ok" onClick=${function () { close(); onOpen(); }}>使い方を見る</button>
      <button type="button" class="more-confirm-cancel" onClick=${close}>閉じる</button>
    </div>
  </section>`;
}
