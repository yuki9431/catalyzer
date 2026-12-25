import { html } from '../../htm-preact-standalone.js';
import { Panel, Tips } from '../ui.js';
import { ConsecutiveFallContent, DmgContributionChart, DmgContributionSubSection, FallOrderContent, GameDurationContent, TeamDeathsHeatmap, TeamDeathsImpactSection, WinRateBarChart, WinRateRowList } from '../charts.js';

var FEW_MATCHES = 10;

function winRateRows(items, name, total) {
  return items.filter(function (r) { return r.matches > 0; }).map(function (r) {
    return { name: name(r), winRate: r.win_rate, sub: (total ? total + '試合中' : '') + r.matches + '試合' + (r.matches < FEW_MATCHES ? '（少ない）' : '') };
  });
}

function ScoreRankPanel({ data }) {
  return html`<${Panel} title="スコア順位と勝率">
    ${[['自分', data.mine], ['相方', data.partner]].map(function (s) {
      return s[1].total > 0 && html`<h3>${s[0]}</h3><${WinRateRowList} entries=${winRateRows(s[1].ranks, function (r) { return r.rank + '位'; }, s[1].total)} />`;
    })}
    <${Tips} tips=${['試合の4人の中でのスコアの順位です。勝率はその順位だった試合のものです']} />
  <//>`;
}

export function PlaystylePane({ frontendData }) {
  var teamDeaths = frontendData.team_deaths;
  var dmg = frontendData.dmg_contribution;
  var fallOrder = frontendData.fall_order;
  var consecutiveFall = frontendData.consecutive_fall;
  var duration = frontendData.game_duration;
  var fallGap = frontendData.fall_gap, scoreRank = frontendData.score_rank;

  var fallItems = [];
  if (fallOrder) {
    ['no_fall', 'first_fall', 'second_fall', 'same_time'].forEach(function (k) {
      if (fallOrder[k] && fallOrder[k].count > 0) {
        var labels = { no_fall: '0落ち', first_fall: '先落ち', second_fall: '後落ち', same_time: '同時落ち' };
        fallItems.push({ name: labels[k], winRate: fallOrder[k].win_rate, matches: fallOrder[k].count });
      }
    });
  }

  var consecutiveFallItems = [];
  if (consecutiveFall) {
    [['mid_fall', '順落ち（試合継続）'], ['no_fall', '順落ちなし']].forEach(function (r) {
      var s = consecutiveFall[r[0]];
      if (s.count > 0) consecutiveFallItems.push({ name: r[1], winRate: s.win_rate, matches: s.count });
    });
  }

  return html`<div class="tabpane">
    ${teamDeaths && teamDeaths.groups.length > 0 && html`<${Panel} title="被撃墜と勝率（自機×僚機）">
      <${TeamDeathsHeatmap} teamDeaths=${teamDeaths} />
      <${TeamDeathsImpactSection} teamDeaths=${teamDeaths} />
    <//>`}

    ${fallOrder && html`<${Panel} title="先落ち/後落ち分析">
      ${fallItems.length > 0 && html`<${WinRateRowList} entries=${fallItems} />`}
      <${FallOrderContent} fallOrder=${fallOrder} />
    <//>`}

    ${consecutiveFall && html`<${Panel} title="順落ち分析">
      <p>順落ち：${consecutiveFall.window_sec}秒以内に2機とも撃墜</p>
      ${consecutiveFallItems.length > 0 && html`<${WinRateRowList} entries=${consecutiveFallItems} />`}
      <${ConsecutiveFallContent} consecutiveFall=${consecutiveFall} />
      ${fallGap && html`<h3>自機と僚機の被撃墜の間隔別の勝率</h3>
        <${WinRateRowList} entries=${winRateRows(fallGap.bands, function (b) { return b.label; })} />
        <${Tips} tips=${['2機とも撃墜された' + fallGap.total + '試合を、最も近い2機の被撃墜の間隔で分けています。試合を終わらせた撃墜は必ず負けになるため除いています']} />`}
    <//>`}

    ${scoreRank && html`<${ScoreRankPanel} data=${scoreRank} />`}

    ${dmg && html`<${Panel} title="ダメージ貢献率">
      <${DmgContributionChart} dmg=${dmg} />
      <${DmgContributionSubSection} dmg=${dmg} />
    <//>`}

    ${duration && html`<${Panel} title="試合時間と勝率">
      <${WinRateBarChart} items=${duration.by_duration} />
      <${GameDurationContent} duration=${duration} />
    <//>`}

    ${!(teamDeaths && teamDeaths.groups.length > 0) && !fallOrder && !consecutiveFall && !scoreRank && !dmg && !duration && html`<${Panel}><p>立ち回りデータがありません。</p><//>`}
  </div>`;
}
