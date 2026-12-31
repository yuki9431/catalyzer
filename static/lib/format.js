import { html } from '../htm-preact-standalone.js';

export function boldText(s) {
  if (s == null) return '';
  var parts = String(s).split(/\*\*(.+?)\*\*/g);
  if (parts.length === 1) return s;
  return parts.map(function (part, i) {
    return i % 2 === 1 ? html`<strong class="tip-bold">${part}</strong>` : part;
  });
}

// % は勝率(勝率の差を含む)だけに付ける。試合の割合は countOf、ダメージの割合は ratio を使う(#457)
export function pct(n) { return n != null ? n.toFixed(1) + '%' : '-'; }
export function countOf(n, total) { return n != null && total ? n + ' / ' + total + '試合' : '-'; }
// 0〜100 の割合を、全体を1とした小数で出す
export function ratio(n) { return n != null ? (Math.round(n) / 100).toFixed(2) : '-'; }
export function num(n, d) { return n != null ? n.toFixed(d != null ? d : 0) : '-'; }

export { MODE_LABELS, TIMEUP_SEC, isTimeUp, modeLabel, winStreaks, streakKey, streakLabel } from './match.js';

function valClass4(n, great, good, bad, terrible, higherIsBetter) {
  if (n == null) return '';
  if (higherIsBetter) {
    if (n >= great) return 'val-great';
    if (n >= good) return 'val-good';
    if (n <= terrible) return 'val-terrible';
    return 'val-bad';
  } else {
    if (n <= great) return 'val-great';
    if (n <= good) return 'val-good';
    if (n >= terrible) return 'val-terrible';
    return 'val-bad';
  }
}

function colorVal(n, great, good, bad, terrible, higherIsBetter, decimals) {
  if (n == null) return '-';
  var cls = valClass4(n, great, good, bad, terrible, higherIsBetter);
  var text = n.toFixed(decimals != null ? decimals : 0);
  return { sortValue: n, display: html`<span class=${cls}>${text}</span>` };
}

// 小数1桁に丸めてから符号を付ける（-0.0 を出さない）
export function signed(n) {
  var r = Math.round(n * 10) / 10 + 0;
  return (r >= 0 ? '+' : '') + r.toFixed(1);
}

// 勝率の色分け。値文字と▲▼は 60/40、バーは 60/50（winrate-color-two-axes）
export function wrMark(wr) { return wr == null ? '' : wr >= 60 ? '▲ ' : wr <= 40 ? '▼ ' : ''; }
export function wrTone(wr) { return wr == null ? '' : wr >= 60 ? 'good' : wr <= 40 ? 'bad' : ''; }
export function wrBarTone(wr) { return wr == null ? null : wr >= 60 ? 'good' : wr >= 50 ? 'mid' : 'bad'; }

export function colorPct(n) {
  if (n == null) return '-';
  var cls = valClass4(n, 60, 50, 50, 40, true);
  var text = n.toFixed(1) + '%';
  return { sortValue: n, display: html`<span class=${cls}>${text}</span>` };
}

export function colorDE(n, d) {
  if (n == null) return '-';
  var cls = valClass4(n, 1.2, 1.0, 1.0, 0.8, true);
  var text = n.toFixed(d != null ? d : 3);
  return { sortValue: n, display: html`<span class=${cls}>${text}</span>` };
}

export function colorDmgGiven(n) { return colorVal(n, 1100, 900, 900, 700, true, 0); }
export function colorDmgTaken(n) { return colorVal(n, 700, 800, 800, 900, false, 0); }
// 撃墜/被撃墜のしきい値[great,good,bad,terrible]。平均用(小数2桁)と単発試合用(整数)で共有する。
var KILLS_T = [1.8, 1.5, 1.5, 1.0];
var DEATHS_T = [1.0, 1.5, 1.5, 2.5];
export function colorKills(n) { return colorVal(n, KILLS_T[0], KILLS_T[1], KILLS_T[2], KILLS_T[3], true, 2); }
export function colorDeaths(n) { return colorVal(n, DEATHS_T[0], DEATHS_T[1], DEATHS_T[2], DEATHS_T[3], false, 2); }
// 整数表示版（単発試合のスコア表など。色分けは同じ、小数点なし）
export function colorKillsInt(n) { return colorVal(n, KILLS_T[0], KILLS_T[1], KILLS_T[2], KILLS_T[3], true, 0); }
export function colorDeathsInt(n) { return colorVal(n, DEATHS_T[0], DEATHS_T[1], DEATHS_T[2], DEATHS_T[3], false, 0); }
export function colorKD(n) { return colorVal(n, 1.5, 1.0, 1.0, 0.6, true, 2); }
export function colorExDmg(n) { return colorVal(n, 200, 160, 160, 100, true, 0); }
export function colorBursts(n) { return colorVal(n, 2.0, 1.5, 1.5, 1.0, true, 2); }

export function cellValue(cell) {
  return cell != null && typeof cell === 'object' && cell.sortValue != null ? cell.sortValue : cell;
}

// SortableTable の数値キー。数値として読めなければ NaN
export function sortNumber(cell) {
  var v = cellValue(cell);
  return typeof v === 'number' ? v : parseFloat(String(v).replace(/[%+戦件回,]/g, ''));
}

export function cellDisplay(cell) {
  return cell != null && typeof cell === 'object' && cell.display != null ? cell.display : cell;
}
