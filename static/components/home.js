import { html, useEffect, useMemo, useState } from '../htm-preact-standalone.js';
import { stopAdvice } from '../analysis/stop.js';
import { compareToday } from '../analysis/today.js';
import { ActionPlanPanel } from './report/action-plan.js';
import { Notice } from './parts.js';
import { Panel } from './ui.js';

var MS_CHIPS = 3;

function md(day) { return Number(day.slice(5, 7)) + '/' + Number(day.slice(8, 10)); }
function fmt(n, digits, unit) { return n.toFixed(digits) + unit; }
function signed(n, digits) { return (n > 0 ? '+' : '') + n.toFixed(digits); }

var MINUTE_MS = 60000;
// 今の時刻。新しい試合が無いと再描画されないので、1分ごとと画面に戻ったときに進める
function useNow() {
  var ref = useState(function () { return new Date(); });
  useEffect(function () {
    function tick() { if (!document.hidden) ref[1](new Date()); }
    var id = setInterval(tick, MINUTE_MS);
    document.addEventListener('visibilitychange', tick);
    return function () { clearInterval(id); document.removeEventListener('visibilitychange', tick); };
  }, []);
  return ref[0];
}

function WinLoss({ s }) {
  return html`<span class="today-wl"><span class="w">${s.wins}勝</span> <span class="l">${s.losses}敗</span></span>`;
}

function TodayCompare({ matches, selectedMs }) {
  var target = selectedMs ? (matches || []).filter(function (m) { return m.ms === selectedMs; }) : matches;
  var c = compareToday(target, useNow());
  if (!c) return html`<p class="today-empty" data-ui="today-empty">まだ試合がありません。</p>`;
  return html`<div data-ui="today-card">
    <div class="today-label">${c.is_today ? '今日' : '前回'} ${md(c.day)}${selectedMs ? '・' + selectedMs : ''}</div>
    <div class="today-title">${c.today.matches}戦 <${WinLoss} s=${c.today} /></div>
    ${!selectedMs && html`<div class="today-ms">${c.by_ms.slice(0, MS_CHIPS).map(function (e) {
      return html`<span class="today-chip">${e.ms} ${e.matches}戦 ${e.wins}勝</span>`;
    })}${c.by_ms.length > MS_CHIPS && html`<span class="today-chip more">ほか${c.by_ms.length - MS_CHIPS}機体</span>`}</div>`}
    ${c.metrics && html`<table class="today-cmp" data-ui="today-compare">
      <thead><tr><th></th><td class="prev">${c.is_today ? '前回' : 'その前'} ${md(c.prev_day)}</td><td>${c.is_today ? '今日' : md(c.day)}</td><td></td></tr></thead>
      <tbody>
        <tr><th>試合数</th><td class="prev">${c.prev.matches}戦</td><td class="now">${c.today.matches}戦</td><td></td></tr>
        ${c.metrics.map(function (x) {
          return html`<tr><th>${x.label}</th><td class="prev">${fmt(x.prev, x.digits, x.unit)}</td><td class="now">${fmt(x.today, x.digits, x.unit)}</td>
            <td class=${x.better === null ? 'flat' : x.better ? 'up' : 'down'}>${signed(x.diff, x.digits)}${x.unit}</td></tr>`;
        })}
      </tbody>
    </table>`}
  </div>`;
}

// 当てはまった目安の説明。now は今の状況、from は崩れ始める所
var STOP_TEXT = {
  losses: function (s) { return s.now + '連敗中です。これまで' + s.from + '連敗以上した後の勝率は'; },
  nth: function (s) { return '次が今日の' + s.now + '戦目です。これまでその日の' + s.from + '戦目以降の勝率は'; },
  minutes: function (s) { return '遊び始めてから' + Math.floor(s.now / 60) + '時間以上たっています。これまで' + s.from / 60 + '時間以上たってからの勝率は'; },
};

// やめどきの案内。疲れは機体や形式に関わらないので、絞り込まない全試合を渡す
export function StopNotice({ matches }) {
  var now = useNow();
  var advice = useMemo(function () { return stopAdvice(matches, now); }, [matches, now]);
  if (!advice.length) return null;
  return html`<div class="stop-advice" data-ui="stop-advice"><${Notice} tone="info">
    <b>今日はここで切り上げるのがおすすめ</b>
    ${advice.map(function (s) { return html`<div>${STOP_TEXT[s.key](s)}${s.win_rate}%、それ以外は${s.other_win_rate}%です。</div>`; })}
    <div>今日の${advice[0].last.slice(11, 16)}の試合までで見ています。</div>
  <//></div>`;
}

// ホーム画面: 今日(無ければ最後に遊んだ日)の成績と前回の比較と、勝率アップミッション
// 挑戦中ミッションは形式で絞らない全試合(focusMatches)で数える。開始時点と枠が形式の切り替えで変わらないように
export function HomeView({ matches, focusMatches, selectedMs, userKey, plan, modeFiltered, onShowMatches }) {
  return html`<div class="tabpane home" data-ui="home">
    <${Panel} title="前回との比較">
      <${TodayCompare} matches=${matches} selectedMs=${selectedMs} />
    <//>
    <${ActionPlanPanel} plan=${plan} selectedMs=${selectedMs} modeFiltered=${modeFiltered} matches=${focusMatches} userKey=${userKey} onShowMatches=${onShowMatches} />
  </div>`;
}
