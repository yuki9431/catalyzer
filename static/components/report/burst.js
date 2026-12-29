import { html } from '../../htm-preact-standalone.js';
import { Panel, Tips } from '../ui.js';
import { BurstCountContent, BurstCrossContent, BurstEndDeathContent, BurstTimingContent, BurstTypeContent, OverlimitContent, WinRateBarChart, WinRateHeatmap } from '../charts.js';

export function BurstPane({ frontendData }) {
  var burstCount = frontendData.burst_count;
  var burstTiming = frontendData.burst_timing;
  var burstType = frontendData.burst_type;
  var overlimit = frontendData.overlimit;
  var cross = frontendData.burst_cross;
  var endDeath = frontendData.burst_end_death;

  var countItems = burstCount && burstCount.by_count ? burstCount.by_count : [];
  var typeItems = burstType && burstType.by_type
    ? burstType.by_type.map(function (t) { return { label: t.label, matches: t.matches, win_rate: t.win_rate }; })
    : [];
  var timingItems = burstTiming && burstTiming.by_timing
    ? burstTiming.by_timing.map(function (t) { return { label: t.label, matches: t.count, win_rate: t.win_rate }; })
    : [];

  return html`<div class="tabpane">
    ${countItems.length > 0 && html`<${Panel} title="覚醒回数と勝率">
      <${WinRateBarChart} items=${countItems} />
      <${BurstCountContent} countData=${burstCount} />
    <//>`}

    ${frontendData.burst_deaths && html`<${Panel} title="覚醒回数と被撃墜数">
      <${WinRateHeatmap} table=${frontendData.burst_deaths} corner="覚醒＼被撃墜" />
      <${Tips} tips=${['試合経過が取れていない試合は含めていません', '試合数の少ないマスは勝率が大きく振れます']} />
    <//>`}

    ${typeItems.length > 0 && html`<${Panel} title="覚醒タイプ別傾向">
      <${WinRateBarChart} items=${typeItems} />
      <${BurstTypeContent} typeData=${burstType} />
    <//>`}

    ${timingItems.length > 0 && html`<${Panel} title="覚醒タイミング">
      <${WinRateBarChart} items=${timingItems} />
      <${BurstTimingContent} timingData=${burstTiming} />
    <//>`}

    ${cross && html`<${Panel} title="クロスバーストと勝率">
      <${WinRateBarChart} items=${cross.by_cross} />
      <${BurstCrossContent} cross=${cross} />
    <//>`}

    ${endDeath && html`<${Panel} title="覚醒が切れた直後の被撃墜と勝率">
      <${WinRateBarChart} items=${endDeath.by_death} />
      <${BurstEndDeathContent} endDeath=${endDeath} />
    <//>`}

    ${overlimit && html`<${Panel} title="OLスタンバイの順番と勝率">
      <${WinRateBarChart} items=${overlimit.by_order} />
      <${OverlimitContent} overlimit=${overlimit} />
    <//>`}

    ${!countItems.length && !typeItems.length && !timingItems.length && !overlimit && html`<${Panel}><p>覚醒データがありません（タイムラインデータが必要です）。</p><//>`}
  </div>`;
}
