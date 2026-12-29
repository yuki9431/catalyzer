import { html } from '../htm-preact-standalone.js';
import { PEER_FEW } from '../analysis/stats.js';
import { compareToday } from '../analysis/today.js';
import { pct } from '../lib/format.js';
import { ActionPlanPanel } from './report/action-plan.js';
import { Panel } from './ui.js';

var MS_CHIPS = 3;

function md(day) { return Number(day.slice(5, 7)) + '/' + Number(day.slice(8, 10)); }
function fmt(n, digits, unit) { return n.toFixed(digits) + unit; }
function signed(n, digits) { return (n > 0 ? '+' : '') + n.toFixed(digits); }

function WinLoss({ s }) {
  return html`<span class="today-wl"><span class="w">${s.wins}勝</span> <span class="l">${s.losses}敗</span></span>`;
}

function TodayCompare({ matches, selectedMs }) {
  var target = selectedMs ? (matches || []).filter(function (m) { return m.ms === selectedMs; }) : matches;
  var c = compareToday(target, new Date());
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

// 総合と同格の勝率を並べる。格下と当たる割合が増えただけで総合が上がって見えるのに気づけるように(#719)
function PeerCompare({ rates }) {
  function cell(r) { return r ? html`${pct(r.win_rate)}<div class="peer-count">${r.matches}戦</div>` : '-'; }
  var few = !rates.peer.recent || rates.peer.recent.matches < PEER_FEW || (rates.peer.prev && rates.peer.prev.matches < PEER_FEW);
  return html`<${Panel} title="総合と同格の勝率">
    <table class="today-cmp" data-ui="peer-compare">
      <thead><tr><th></th><td class="prev">その前の${rates.days}日</td><td>直近${rates.days}日</td><td></td></tr></thead>
      <tbody>${[['総合', rates.all], ['同格', rates.peer]].map(function (r) {
        var d = r[1].diff;
        return html`<tr><th>${r[0]}</th><td class="prev">${cell(r[1].prev)}</td><td class="now">${cell(r[1].recent)}</td>
          <td class=${!d ? 'flat' : d > 0 ? 'up' : 'down'}>${d === null ? '' : signed(d, 1) + '%'}</td></tr>`;
      })}</tbody>
    </table>
    <p class="action-hint">同格は、相手2人の階級の平均が自分以上の試合です。日数は遊んだ日で数え、階級が分からない試合は同格に含めません。${few ? '同格の試合が' + PEER_FEW + '戦に届かない期間は、勝率が大きく振れます。' : ''}</p>
  <//>`;
}

// ホーム画面: 今日(無ければ最後に遊んだ日)の成績と前回の比較と、勝率アップミッション
// 挑戦中ミッションは形式で絞らない全試合(focusMatches)で数える。開始時点と枠が形式の切り替えで変わらないように
export function HomeView({ matches, focusMatches, selectedMs, userKey, plan, peerRates, peerOnly, onPeerOnly, modeFiltered, onShowMatches }) {
  return html`<div class="tabpane home" data-ui="home">
    <${Panel} title="前回との比較">
      <${TodayCompare} matches=${matches} selectedMs=${selectedMs} />
    <//>
    ${peerRates && (peerRates.all.recent || peerRates.all.prev) && html`<${PeerCompare} rates=${peerRates} />`}
    <${ActionPlanPanel} plan=${plan} peerOnly=${peerOnly} onPeerOnly=${onPeerOnly} selectedMs=${selectedMs} modeFiltered=${modeFiltered} matches=${focusMatches} userKey=${userKey} onShowMatches=${onShowMatches} />
  </div>`;
}
