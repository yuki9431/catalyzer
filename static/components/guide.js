// 使い方ガイド。画面を初めて開いたときの案内(Tour)と、「その他」から開く説明(GuideView)
import { html, useEffect, useRef, useState } from '../htm-preact-standalone.js';
import { markTourSeen, resetTours, tourSeen } from '../lib/guide.js';
import { GUIDE_ANALYSES, GUIDE_IMPORT, GUIDE_LEAD, GUIDE_READING, GUIDE_SCREENS, GUIDE_STEPS, GUIDE_TOURS } from '../lib/guide-text.js';
import { Layer } from './popover.js';
import { Panel } from './ui.js';

// --- 画面を初めて開いたときの案内 ---

var START_DELAY_MS = 300;   // トロフィーの獲得の知らせが先に出るのを待つ
var PAD = 6;                // 照らす範囲の余白
var TOP_ROOM = 96;          // 上部バーに隠れない位置
var MAX_LIT = 0.4;          // 照らす高さの上限(画面の高さに対する割合)。残りに説明を置く

// at は [セレクタ, 含む文字]。文字は同じ部品が並ぶときに選ぶため
function findTarget(at) {
  return Array.from(document.querySelectorAll(at[0])).find(function (e) {
    return (!at[1] || e.textContent.includes(at[1])) && e.getClientRects().length > 0;
  }) || null;
}

function litRect(el) {
  var r = el.getBoundingClientRect();
  var left = Math.max(4, r.left - PAD), right = Math.min(window.innerWidth - 4, r.right + PAD);
  return { top: r.top - PAD, left: left, width: right - left, height: Math.min(r.height + PAD * 2, window.innerHeight * MAX_LIT) };
}

function TourLayer({ steps, onClose, onOpenGuide }) {
  var idxRef = useState(0), litRef = useState(null);
  var idx = idxRef[0], lit = litRef[0], setLit = litRef[1];
  var cardRef = useRef(null);
  var step = steps[idx], last = idx === steps.length - 1;
  // 開いた層が背面のスクロールを止めた後の位置で測る
  useEffect(function () {
    var el = findTarget(step.at);
    if (!el) { setLit(null); return undefined; }
    var r = el.getBoundingClientRect();
    var fixed = !!el.closest('[data-ui="tabbar"]');
    if (!fixed && (r.top < TOP_ROOM || r.bottom > window.innerHeight * 0.6)) window.scrollBy(0, r.top - TOP_ROOM);
    function measure() {
      // 再描画で部品が入れ替わることがある
      if (!el || !el.isConnected) el = findTarget(step.at);
      setLit(el ? litRect(el) : null);
    }
    measure();
    window.addEventListener('resize', measure);
    // 読み込みの続きで上の内容が増えると、照らす場所がずれる
    var watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (watch) { watch.observe(el); watch.observe(document.body); }
    return function () { window.removeEventListener('resize', measure); if (watch) watch.disconnect(); };
  }, [idx]);
  var cardHeight = cardRef.current ? cardRef.current.offsetHeight : 200;
  var above = !!lit && lit.top + lit.height > window.innerHeight - cardHeight - 32;
  return html`<${Layer} ui="tour" label=${'この画面の案内: ' + steps[0].title} className="tour" onClose=${onClose}>
    ${lit ? html`<div class="tour-light" data-ui="tour-light" aria-hidden="true" style=${{ top: lit.top + 'px', left: lit.left + 'px', width: lit.width + 'px', height: lit.height + 'px' }}></div>` : html`<div class="tour-dim" aria-hidden="true"></div>`}
    <div class=${'tour-card' + (above ? ' above' : '')} data-ui="tour-card" ref=${cardRef}>
      <div aria-live="polite">
        <p class="tour-count">${idx + 1} / ${steps.length}</p>
        <h2>${step.title}</h2>
        <p class="tour-text">${step.text}</p>
      </div>
      <div class="tour-actions">
        <button type="button" class="ui-action" data-ui=${last ? 'tour-guide' : 'tour-skip'} onClick=${last ? function () { onClose(); onOpenGuide(); } : onClose}>${last ? '詳しい使い方' : 'スキップ'}</button>
        <button type="button" class="search-apply" data-ui="tour-next" onClick=${last ? onClose : function () { idxRef[1](idx + 1); }}>${last ? '閉じる' : '次へ'}</button>
      </div>
    </div>
  </${Layer}>`;
}

// その画面の案内をまだ見ていなければ出す。今の画面に無い部品の説明は飛ばし、1つも無ければ次に開いたときに持ち越す。
// 閉じたら、飛ばした説明も含めてその画面は見たことにする(後から1つだけ出しても唐突なため)
export function Tour({ view, onOpenGuide }) {
  var ref = useState(null);
  var steps = ref[0], setSteps = ref[1];
  // 部品が後から増えることがあるので、出すまでは描画のたびに見直す
  useEffect(function () {
    if (steps || !GUIDE_TOURS[view] || tourSeen(view)) return undefined;
    var id = setTimeout(function () {
      if (document.querySelector('[role="dialog"]')) return;
      var app = document.documentElement.hasAttribute('data-standalone');
      var found = GUIDE_TOURS[view].filter(function (s) { return (s.app === undefined || s.app === app) && findTarget(s.at); });
      if (found.length) setSteps(found);
    }, START_DELAY_MS);
    return function () { clearTimeout(id); };
  });
  if (!steps) return null;
  return html`<${TourLayer} steps=${steps} onOpenGuide=${onOpenGuide} onClose=${function () { markTourSeen(view); setSteps(null); }} />`;
}

// --- 「その他」から開く説明 ---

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

function ReplayTours() {
  var ref = useState(false);
  return html`<${Panel} title="画面の案内">
    <p class="guide-lead">画面を初めて開いたときの案内を、もう一度見られます。</p>
    <button type="button" class="ui-action" data-ui="guide-replay" disabled=${ref[0]} onClick=${function () { resetTours(); ref[1](true); }}>もう一度出す</button>
    ${ref[0] && html`<p class="guide-lead" role="status">次に各画面を開いたときに出ます。</p>`}
  </${Panel}>`;
}

export function GuideView() {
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
    <${ReplayTours} />
  </div>`;
}
