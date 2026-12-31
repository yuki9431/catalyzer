import { html, useEffect, useMemo, useRef, useState } from '../htm-preact-standalone.js';
import { advanceFocus } from '../analysis/coach.js';
import { RANKS, STAR_STEPS, TROPHY_KINDS, TROPHY_MATCHES, createTrophyStore, rankOf, trophyId, trophyNews, trophyShelf } from '../lib/trophies.js';
import { Layer } from './popover.js';
import { Notice } from './parts.js';
import { Panel } from './ui.js';

// 獲得済みのトロフィー {list, status, news, nextNews, skipNews, laps}。news はまだ知らせていない獲得。
// api は app.js の TROPHY_ACTIONS、focuses は挑戦中のミッションの { load(userKey), save(userKey, ms, focus) }。
// どの画面にいても、試合が増えるたびに機体ごとの挑戦の全部で終わった周を判定し、次の周へ進める。laps は進めるたびに増える
export function useTrophies(userKey, api, data, matches, focuses) {
  var ref = useState(null);
  var newsRef = useState([]);
  var lapsRef = useState(0);
  var store = useMemo(function () { return createTrophyStore(userKey, api, ref[1]); }, [userKey]);
  // ログアウトの後に届いた応答で、消した端末の保存を書き戻さない
  useEffect(function () { return store.close; }, [store]);
  // 初回ログインでは分析の完了時に使えるようになるため、data の更新でも突き合わせる
  useEffect(function () { store.sync(); }, [store, data]);
  useEffect(function () {
    var running = focuses.load(userKey), news = [], moved = false;
    Object.keys(running).forEach(function (ms) {
      var next = advanceFocus(running[ms], ms, matches || []);
      if (next.focus === running[ms]) return;
      moved = true;
      var fresh = next.trophies.filter(function (t) { return !store.has(t); });
      news = news.concat(fresh);
      // 先に進めると、途中で閉じたときにトロフィーを取りこぼす
      fresh.forEach(function (t) { store.award(t); });
      focuses.save(userKey, ms, next.focus);
    });
    if (news.length) newsRef[1](function (prev) { return prev.concat(news); });
    if (moved) lapsRef[1](function (n) { return n + 1; });
  }, [store, matches]);
  return Object.assign({ news: newsRef[0], nextNews: function () { newsRef[1](function (prev) { return prev.slice(1); }); }, skipNews: function () { newsRef[1]([]); }, laps: lapsRef[0] }, ref[0] || store.state());
}

var LAUREL = [[50, 196, -90], [34, 171, -68], [26, 144, -45], [25, 116, -23], [32, 88, 0], [46, 60, 22]];

// 段階で形も変える(ブロンズ=取っ手なし、シルバー=取っ手、ゴールド=取っ手と月桂樹)。rank が無ければ「？」の影
export function TrophyIcon({ rank, large }) {
  var key = rank ? rank.key : 'none';
  var handle = 'M64 58C30 48 22 74 35 97c9 14 25 20 41 20';
  var laurel = LAUREL.map(function (l, i) {
    return html`<ellipse class=${i % 2 ? 'cup-m' : 'cup-d'} cx=${l[0]} cy=${l[1]} rx="7" ry="15" transform=${'rotate(' + l[2] + ' ' + l[0] + ' ' + l[1] + ')'} />`;
  });
  return html`<svg class=${'trophy-cup ' + key + (large ? ' trophy-cup-large' : '')} viewBox="0 0 220 232" aria-hidden="true">
    ${key === 'gold' && html`<g transform="translate(-6 0)">${laurel}</g><g transform="translate(226 0) scale(-1 1)">${laurel}</g>`}
    ${key !== 'bronze' && html`<path class="cup-handle-m" d=${handle} /><path class="cup-handle-d" d=${handle} transform="translate(220 0) scale(-1 1)" />`}
    <path class="cup-m" d="M58 42c0 50 12 92 52 100 40-8 52-50 52-100z" /><path class="cup-d" d="M122 42h40c0 50-12 92-52 100 16-22 14-60 12-100z" />
    <path class="cup-l" d="M72 58h13c0 26 4 44 12 60-16-12-24-32-25-60z" /><rect class="cup-l" x="52" y="34" width="116" height="14" rx="7" /><path class="cup-m" d="M122 34h39a7 7 0 0 1 0 14h-39z" />
    <path class="cup-d" d="M101 140h18v26h-18z" /><rect class="cup-m" x="82" y="164" width="56" height="13" rx="5" /><path class="cup-base" d="M72 181h76l6 32a6 6 0 0 1-6 7H72a6 6 0 0 1-6-7z" />
    ${rank ? html`<rect class="cup-m" x="90" y="193" width="40" height="13" rx="3" />` : html`<text class="cup-q" x="110" y="112" text-anchor="middle">?</text>`}
  </svg>`;
}

// ★の並び。読み上げには数だけを伝える
export function Stars({ star }) {
  return html`<span class="trophy-stars" role="img" aria-label=${'★' + star.stars}>${STAR_STEPS.map(function (_, i) { return html`<i class=${i < star.stars ? 'on' : ''}>★</i>`; })}</span>`;
}

// 段階が上がるほど派手にする。ブロンズは紙吹雪なし
var CONFETTI = { gold: 110, silver: 60 };
var CONFETTI_COLORS = ['m', 'l', 'a', 'b'];

function Confetti({ rank }) {
  var ref = useRef(null);
  useEffect(function () {
    var box = ref.current;
    if (!box || !box.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    var fall = window.innerHeight * 0.75;
    var running = Array.from({ length: CONFETTI[rank.key] || 0 }, function (_, i) {
      var el = document.createElement('i');
      el.className = 'trophy-confetti-' + CONFETTI_COLORS[i % CONFETTI_COLORS.length];
      box.appendChild(el);
      var angle = Math.random() * Math.PI * 2, dist = 120 + Math.random() * (rank.key === 'gold' ? 330 : 220);
      var x = Math.cos(angle) * dist, y = Math.sin(angle) * dist - 90;
      var anim = el.animate([
        { opacity: 1, transform: 'translate(0,0) scale(.4)' },
        { opacity: 1, transform: 'translate(' + x + 'px,' + y + 'px) rotate(' + Math.random() * 720 + 'deg)', offset: 0.35, easing: 'ease-in' },
        { opacity: 0, transform: 'translate(' + x * 1.15 + 'px,' + (y + fall) + 'px) rotate(' + Math.random() * 1800 + 'deg)' },
      ], { duration: 2200 + Math.random() * 1500, delay: 260 + Math.random() * 180, easing: 'ease-out', fill: 'backwards' });
      anim.onfinish = function () { el.remove(); };
      return anim;
    });
    return function () { running.forEach(function (a) { a.cancel(); }); };
  }, []);
  return html`<div class="trophy-confetti" data-ui="trophy-confetti" aria-hidden="true" ref=${ref}></div>`;
}

// 獲得した直後に1回だけ出す全画面の知らせ。複数あれば1つずつ続けて出し、残りはスキップできる
export function TrophyPopup({ trophies, onShowTrophies }) {
  if (!trophies.news.length) return null;
  // 続けて知らせる分は、まだ持っていないものとして文言を決める
  var waiting = {};
  trophies.news.forEach(function (t) { waiting[trophyId(t)] = true; });
  var left = trophies.news.length - 1;
  var n = trophyNews(trophies.list.filter(function (t) { return !waiting[trophyId(t)]; }), trophies.news[0]);
  var note = n.starUp ? '★' + n.star.stars + ' に到達' : n.promoted ? n.before.label + ' → ' + n.rank.label + ' に昇格' : !n.before ? 'はじめて獲得' : '';
  return html`<${Layer} key=${trophyId(n.trophy)} ui="trophy-popup" label=${n.rank.label + 'のトロフィーを獲得'} className=${'trophy-popup ' + n.rank.key} onClose=${trophies.skipNews}>
    <div class="trophy-rays" aria-hidden="true"></div>
    <${Confetti} rank=${n.rank} />
    <div class="trophy-popup-main">
      <${TrophyIcon} rank=${n.rank} large />
      <p class="trophy-popup-lead">トロフィー獲得！</p>
      <p class="trophy-popup-rank">${n.rank.label}${n.count > 1 && html` <small>×${n.count}</small>`}</p>
      <h2>${n.trophy.title}</h2>
      <p class="trophy-popup-sub">${TROPHY_MATCHES}戦中${n.trophy.achieved}戦 達成</p>
      <${Stars} star=${n.star} />
      ${note ? html`<p class="trophy-popup-note">${note}</p>` : n.star.left > 0 && html`<p class="trophy-popup-sub">★${n.star.stars + 1}まで あと${n.star.left}</p>`}
      <div class="trophy-popup-actions">
        ${left > 0 ? html`<button type="button" class="ui-action" data-ui="trophy-popup-skip" onClick=${trophies.skipNews}>スキップ</button>
        <button type="button" class="search-apply" data-ui="trophy-popup-next" onClick=${trophies.nextNews}>次へ（あと${left}個）</button>`
        : html`<button type="button" class="ui-action" data-ui="trophy-popup-close" onClick=${trophies.skipNews}>閉じる</button>
        <button type="button" class="search-apply" data-ui="trophy-popup-shelf" onClick=${function () { trophies.skipNews(); onShowTrophies(); }}>一覧を見る</button>`}
      </div>
    </div>
  </${Layer}>`;
}

var NOTICE = {
  local: 'この端末に保存した分だけを出しています。ログイン状態を保持すると、他の端末でも見られます。ログアウトすると、この端末の分は消えます。',
  error: 'サーバーのトロフィーを読み込めませんでした。この端末に保存した分だけを出しています。',
  pending: 'サーバーに保存できていないトロフィーがあります。ログアウトすると、その分は消えます。',
};

// 1つの種類で見せる記録の数。周回で増え続けるため新しい分だけ出す
var HISTORY_MAX = 10;

// 棚の1つを開いた中身。challenge は { current: 今の周を始めている挑戦の { title, done(終わった試合数) } か null, key: 挑戦中の種類, target: 対象の機体, missionFor(key), start(mission) }
function ShelfDetail({ item, challenge }) {
  var ref = useState(false);
  var confirming = ref[0], setConfirming = ref[1];
  var rowRef = useRef(null);
  // 棚の下のほうを押すと中身が画面の外に開くので、見える所まで送る
  useEffect(function () { if (rowRef.current) rowRef.current.scrollIntoView({ block: 'nearest' }); }, []);
  // 押したボタンごと入れ替わるので、フォーカスを移す。続けて押しても記録が消えないよう「やめる」に置く
  var cancelRef = useRef(null), startRef = useRef(null), asked = useRef(false);
  useEffect(function () {
    var to = confirming ? cancelRef.current : asked.current ? startRef.current : null;
    asked.current = confirming;
    if (to) to.focus({ preventScroll: true });
  }, [confirming]);
  var running = challenge.key === item.key;
  var mission = challenge.missionFor(item.key);
  return html`<li class="trophy-detail" data-ui="trophy-detail" ref=${rowRef}>
    <h3>${item.label}${running && html`<small>挑戦中</small>`}</h3>
    ${!item.retired && html`<p>${item.star.left > 0 ? '★' + (item.star.stars + 1) + 'まで あと' + item.star.left : '★が5つそろいました'}</p><div class="trophy-bar" aria-hidden="true"><i style=${{ width: item.star.ratio * 100 + '%' }}></i></div>`}
    ${mission && !running && html`<p>挑戦する内容: ${mission.title}（${challenge.target}）<br />達成条件: ${mission.condition}</p>`}
    ${item.items.length > 0 && html`<ul class="trophy-history">${item.items.slice(0, HISTORY_MAX).map(function (t) {
      return html`<li key=${trophyId(t)}><span>${t.completed.slice(0, 10).replace(/-/g, '/')}・${rankOf(t.achieved).label}・${t.ms || '全機体'}</span><strong>${TROPHY_MATCHES}戦中${t.achieved}戦</strong></li>`;
    })}</ul>`}
    ${running ? null : !mission ? html`<p data-ui="trophy-locked">${item.retired ? '今は出していないミッションです。' : '目標の数値を決められるだけの勝ち試合がまだありません。試合が増えると挑戦できます。'}</p>`
      : confirming && challenge.current ? html`<p id="trophyReplaceNote">挑戦中の「${challenge.current.title}」は、今の周の${challenge.current.done}戦の記録が残りません。獲得したトロフィーは残ります。</p>
        <div class="focus-actions"><button type="button" class="focus-btn" data-ui="trophy-challenge-replace" aria-describedby="trophyReplaceNote" onClick=${function () { challenge.start(mission); }}>入れ替えて挑戦</button>
        <button type="button" class="focus-btn ghost" data-ui="trophy-challenge-cancel" aria-describedby="trophyReplaceNote" ref=${cancelRef} onClick=${function () { setConfirming(false); }}>やめる</button></div>`
      : html`<button type="button" class="focus-btn" data-ui="trophy-challenge" ref=${startRef} onClick=${function () { if (challenge.current) setConfirming(true); else challenge.start(mission); }}>このミッションに挑戦</button>`}
  </li>`;
}

var RANK_SHORT = { gold: '金', silver: '銀', bronze: '銅' };
var RANKS_UP = RANKS.slice().reverse();

export function TrophiesView({ trophies, challenge }) {
  var openRef = useState(null);
  var open = openRef[0], setOpen = openRef[1];
  var shelf = trophyShelf(trophies.list);
  var max = TROPHY_KINDS.length * STAR_STEPS.length;
  var stars = shelf.slice(0, TROPHY_KINDS.length).reduce(function (n, k) { return n + k.star.stars; }, 0);
  return html`<div class="tabpane">
    <${Panel} title="トロフィー">
      <div class="trophy-progress" data-ui="trophy-progress"><strong>★ ${stars} / ${max}</strong><div class="trophy-bar" aria-hidden="true"><i style=${{ width: stars / max * 100 + '%' }}></i></div></div>
      <ul class="trophy-counts" data-ui="trophy-counts">${RANKS.map(function (r) {
        return html`<li><span>${r.label}</span><strong class=${r.key}>${shelf.reduce(function (n, k) { return n + k.counts[r.key]; }, 0)}</strong></li>`;
      })}</ul>
      <p class="more-lead">${TROPHY_MATCHES}戦中の達成数: ${RANKS_UP.map(function (r) { return RANK_SHORT[r.key] + ' ' + r.min; }).join('・')}<br />★のたまり方: ${RANKS_UP.map(function (r) { return RANK_SHORT[r.key] + ' ' + r.worth; }).join('・')}</p>
      ${NOTICE[trophies.status] && html`<${Notice}>${NOTICE[trophies.status]}</${Notice}>`}
      <ul class="trophy-shelf" data-ui="trophy-shelf">${shelf.map(function (k) {
        var isOpen = open === k.key;
        return html`<li key=${k.key}><button type="button" class=${'trophy-slot ' + (k.best ? k.best.key : 'none')} aria-expanded=${isOpen} onClick=${function () { setOpen(isOpen ? null : k.key); }}>
          <${TrophyIcon} rank=${k.best} /><span>${k.label}</span><${Stars} star=${k.star} />
          ${k.best ? html`<span class="trophy-slot-counts">${RANKS.filter(function (r) { return k.counts[r.key]; }).map(function (r) { return html`<b class=${r.key}>${RANK_SHORT[r.key]}${k.counts[r.key]}</b>`; })}</span>` : html`<span class="visually-hidden">未獲得</span>`}</button></li>
          ${isOpen && html`<${ShelfDetail} key=${k.key + '-detail'} item=${k} challenge=${challenge} />`}`;
      })}</ul>
    </${Panel}>
  </div>`;
}
