import { TIMEUP_SEC, isTimeUp, modeLabel } from '../lib/match.js';
import { playDay } from '../lib/play-day.js';

// --- 分析関数 ---
// 試合データの配列を受け取り、各種統計・分析結果を返す純粋な計算関数群。
// Python scripts/analyze.py の data_* 関数に対応する。

export var PERIOD_DAYS = { '90d': 90, '60d': 60, '30d': 30, '14d': 14, '7d': 7, '3d': 3, '1d': 1 };

// 基本データ各指標の基準レンジ [0%側の値, 100%側の値]。レーダー等の0-100正規化で共有する。
// 守備系(被ダメ・被撃墜)は「小さいほど良い」ため大小を逆に置く。
export var METRIC_RANGE = {
  dmgGiven: [600, 1200],
  kills: [0.5, 2.5],
  bursts: [0, 2.5],
  dmgTaken: [1200, 600],
  deaths: [2.5, 0.5],
  exDmg: [80, 250],
};

// 値を [min, max] 基準で 0-100 に写像（min>max の反転軸も同式で処理）。null は 0。
export function clampN(v, min, max) {
  if (v == null) return 0;
  return Math.max(0, Math.min(100, (v - min) / (max - min) * 100));
}

// METRIC_RANGE のキーで指標を 0-100 に正規化する。基本データ・レーダーで共用。
export function clampMetric(v, key) {
  var r = METRIC_RANGE[key];
  return clampN(v, r[0], r[1]);
}

var COST_LABEL = {3000: '3000コスト', 2500: '2500コスト', 2000: '2000コスト', 1500: '1500コスト'};
export var COST_FATAL_DEATHS = {3000: 2, 2500: 3, 2000: 3, 1500: 4};
var TEAM_DEATH_MAX = 3;   // これ以上は "3+" に集約

// --- Internal Helpers ---

export function jsWinRate(matches) {
  if (!matches.length) return 0;
  var w = 0;
  for (var i = 0; i < matches.length; i++) { if (matches[i].win) w++; }
  return w / matches.length * 100;
}

export function jsDmgEfficiency(matches) {
  if (!matches.length) return 0;
  var g = 0, t = 0;
  for (var i = 0; i < matches.length; i++) { g += matches[i].dmg_given; t += matches[i].dmg_taken; }
  return t > 0 ? g / t : 0;
}

function round1(n) { return Math.round(n * 10) / 10; }
function round2(n) { return Math.round(n * 100) / 100; }
function round3(n) { return Math.round(n * 1000) / 1000; }

export function jsAvg(arr) { return arr.length ? arr.reduce(function (a, b) { return a + b; }, 0) / arr.length : 0; }
function jsWinsLosses(ms) { var w = ms.filter(function (m) { return m.win; }).length; return [w, ms.length - w]; }
function jsKdRatio(ms) { var k = 0, d = 0; ms.forEach(function (m) { k += m.kills; d += m.deaths; }); return d > 0 ? k / d : 0; }
function jsAvgBursts(ms) {
  var valid = ms.filter(function (m) { return m.actions && m.actions.length > 0; });
  if (!valid.length) return null;
  return jsAvg(valid.map(function (m) { return m.bursts; }));
}

export function jsGetDeathEvents(actions) {
  return (actions || []).filter(function (a) { return a.action === 'death'; });
}
export function jsGetBurstEvents(actions) {
  return (actions || []).filter(function (a) { return a.action === 'exbst-f' || a.action === 'exbst-s' || a.action === 'exbst-e'; });
}

// --- Exported Analysis Functions ---

// 対戦形式で絞る。'all' 以外では形式不明の試合を除く
export function filterByMode(matches, mode) {
  if (!modeLabel(mode)) return matches;
  return matches.filter(function (m) { return m.mode === mode; });
}

// 直近 days プレイ日の試合。日付の区切りはホームの「今日」と同じ朝5時(#517)
export function filterByPlayDays(matches, days) {
  if (!matches.length) return [];
  var dateSet = {};
  for (var i = 0; i < matches.length; i++) {
    dateSet[playDay(matches[i].date)] = true;
  }
  var playDates = Object.keys(dateSet).sort().reverse();
  var targetDates = {};
  for (var i = 0; i < Math.min(days, playDates.length); i++) {
    targetDates[playDates[i]] = true;
  }
  return matches.filter(function (m) { return targetDates[playDay(m.date)]; });
}

export function computeTimeOfDay(matches) {
  var hourly = {};
  for (var i = 0; i < matches.length; i++) {
    var hour = parseInt(matches[i].date.substring(11, 13), 10);
    if (!hourly[hour]) hourly[hour] = [];
    hourly[hour].push(matches[i]);
  }
  var hours = [];
  for (var h = 0; h < 24; h++) {
    if (!hourly[h]) continue;
    var ms = hourly[h];
    var wr = jsWinRate(ms);
    hours.push({ hour: h, matches: ms.length, win_rate: round1(wr), dmg_efficiency: round3(jsDmgEfficiency(ms)), mark: wr >= 70 ? 'good' : wr <= 40 ? 'bad' : '' });
  }
  var tips = [];
  var good = [], bad = [];
  for (var h in hourly) {
    if (hourly[h].length >= 5) {
      var wr = jsWinRate(hourly[h]);
      if (wr >= 70) good.push(Number(h));
      if (wr <= 40) bad.push(Number(h));
    }
  }
  good.sort(function (a, b) { return a - b; });
  bad.sort(function (a, b) { return a - b; });
  if (good.length) tips.push('勝率70%以上の時間帯（5戦以上）: **' + good.map(function (h) { return h + '時台'; }).join('、') + '**');
  if (bad.length) tips.push('勝率40%以下の時間帯（5戦以上）: **' + bad.map(function (h) { return h + '時台'; }).join('、') + '**');
  return { hours: hours, tips: tips };
}

// 'YYYY-MM-DD…' の曜日(月=0)。端末のタイムゾーンを使わない
function dowOf(date) { return (new Date(date.substring(0, 10) + 'T00:00:00Z').getUTCDay() + 6) % 7; }

export function computeDayOfWeek(matches) {
  var DOW_NAMES = ['月', '火', '水', '木', '金', '土', '日'];
  var daily = {};
  var weekdayData = [], weekendData = [];
  for (var i = 0; i < matches.length; i++) {
    var m = matches[i];
    var dow = dowOf(m.date);
    if (!daily[dow]) daily[dow] = [];
    daily[dow].push(m);
    if (dow < 5) weekdayData.push(m); else weekendData.push(m);
  }
  var days = [];
  for (var dow = 0; dow < 7; dow++) {
    if (daily[dow]) {
      days.push({ dow: dow, name: DOW_NAMES[dow], matches: daily[dow].length, win_rate: round1(jsWinRate(daily[dow])), dmg_efficiency: round3(jsDmgEfficiency(daily[dow])) });
    }
  }
  var wdWr = weekdayData.length ? jsWinRate(weekdayData) : 0;
  var weWr = weekendData.length ? jsWinRate(weekendData) : 0;
  var diff = Math.abs(wdWr - weWr);
  var tips = [];
  if (weekdayData.length && weekendData.length && diff >= 10) {
    var better = wdWr > weWr ? '平日' : '土日';
    var worse = wdWr > weWr ? '土日' : '平日';
    tips.push('**' + better + '**の勝率は' + worse + 'より **' + Math.round(diff) + '%** 高い');
  }
  return {
    weekday: weekdayData.length ? { matches: weekdayData.length, win_rate: round1(wdWr), dmg_efficiency: round3(jsDmgEfficiency(weekdayData)) } : { matches: 0, win_rate: 0, dmg_efficiency: 0 },
    weekend: weekendData.length ? { matches: weekendData.length, win_rate: round1(weWr), dmg_efficiency: round3(jsDmgEfficiency(weekendData)) } : { matches: 0, win_rate: 0, dmg_efficiency: 0 },
    days: days,
    tips: tips,
  };
}

// calendarDay は日付指定の期間用。実際の日付で絞った試合を朝5時で区切ると、範囲外の日が出る
export function computeDailyTrend(matches, calendarDay) {
  var DOW_NAMES = ['月', '火', '水', '木', '金', '土', '日'];
  // 年をまたいでも同じ月日を合算しないよう YYYY-MM-DD で集計し、表示だけ MM/DD にする。日の区切りは期間と同じ朝5時
  var daily = {};
  for (var i = 0; i < matches.length; i++) {
    var m = matches[i];
    var dayKey = calendarDay ? m.date.slice(0, 10) : playDay(m.date);
    if (!daily[dayKey]) daily[dayKey] = [];
    daily[dayKey].push(m);
  }
  var sortedKeys = Object.keys(daily).sort();
  function label(dayKey) { return dayKey.substring(5).replace('-', '/'); }
  var results = sortedKeys.map(function (dayKey) {
    var ms = daily[dayKey];
    var wr = jsWinRate(ms);
    var dow = dowOf(dayKey);
    return { date: label(dayKey), sort_key: Number(dayKey.replace(/-/g, '')), dow_name: DOW_NAMES[dow], matches: ms.length, win_rate: round1(wr), dmg_efficiency: round3(jsDmgEfficiency(ms)), mark: wr >= 70 ? 'good' : wr <= 40 ? 'bad' : '' };
  });
  var tips = [];
  var badDays = sortedKeys.filter(function (ds) { return jsWinRate(daily[ds]) <= 40 && daily[ds].length >= 5; }).map(label);
  if (badDays.length) tips.push('勝率40%以下の日（5戦以上）: **' + badDays.join(', ') + '**');
  return { days: results, tips: tips };
}

export function computeBasicStats(matches) {
  var n = matches.length;
  var wl = jsWinsLosses(matches);
  var w = wl[0], l = wl[1];
  var wr = n > 0 ? w / n * 100 : 0;
  var kd = jsKdRatio(matches);
  var eff = jsDmgEfficiency(matches);
  var ab = jsAvgBursts(matches);

  return {
    matches: n,
    wins: w,
    losses: l,
    win_rate: round1(wr),
    avg_dmg_given: Math.round(jsAvg(matches.map(function (m) { return m.dmg_given; }))),
    avg_dmg_taken: Math.round(jsAvg(matches.map(function (m) { return m.dmg_taken; }))),
    dmg_efficiency: round3(eff),
    avg_kills: round2(jsAvg(matches.map(function (m) { return m.kills; }))),
    avg_deaths: round2(jsAvg(matches.map(function (m) { return m.deaths; }))),
    kd_ratio: round2(kd),
    avg_ex_dmg: Math.round(jsAvg(matches.map(function (m) { return m.ex_dmg; }))),
    avg_bursts: ab !== null ? round2(ab) : null,
    tips: [],
  };
}

export function computeWinLossPattern(matches) {
  var wins = matches.filter(function (m) { return m.win; });
  var losses = matches.filter(function (m) { return !m.win; });

  function kdOf(rows) {
    var tk = 0, td = 0;
    rows.forEach(function (d) { tk += d.kills; td += d.deaths; });
    return td > 0 ? tk / td : 0;
  }
  function avgOf(key, rows) { return rows.length ? jsAvg(rows.map(function (d) { return d[key]; })) : 0; }

  var metrics = [];
  function addMetric(label, w, l, nd) {
    var factor = Math.pow(10, nd);
    metrics.push({
      label: label,
      win_avg: w !== null ? Math.round(w * factor) / factor : null,
      loss_avg: l !== null ? Math.round(l * factor) / factor : null,
      diff: (w !== null && l !== null) ? Math.round((w - l) * factor) / factor : null,
    });
  }

  addMetric('平均与ダメージ', avgOf('dmg_given', wins), avgOf('dmg_given', losses), 1);
  addMetric('平均被ダメージ', avgOf('dmg_taken', wins), avgOf('dmg_taken', losses), 1);
  addMetric('与被ダメ比', wins.length ? jsDmgEfficiency(wins) : 0, losses.length ? jsDmgEfficiency(losses) : 0, 3);
  addMetric('平均撃墜', avgOf('kills', wins), avgOf('kills', losses), 2);
  addMetric('平均被撃墜', avgOf('deaths', wins), avgOf('deaths', losses), 2);
  addMetric('K/D比', wins.length ? kdOf(wins) : 0, losses.length ? kdOf(losses) : 0, 2);
  addMetric('平均EXダメージ', avgOf('ex_dmg', wins), avgOf('ex_dmg', losses), 1);
  addMetric('平均覚醒回数', jsAvgBursts(wins), jsAvgBursts(losses), 2);

  // コスト帯別
  var costGroups = {};
  matches.forEach(function (d) {
    var cost = d.ms_cost || 0;
    if (COST_LABEL[cost]) {
      if (!costGroups[cost]) costGroups[cost] = [];
      costGroups[cost].push(d);
    }
  });

  var costPatterns = [];
  var costKeys = Object.keys(costGroups).map(Number).sort(function (a, b) { return b - a; });
  costKeys.forEach(function (cost) {
    var data = costGroups[cost];
    if (data.length < 3) return;
    var cWins = data.filter(function (d) { return d.win; });
    var cLosses = data.filter(function (d) { return !d.win; });
    if (!cWins.length || !cLosses.length) return;

    var fatal = COST_FATAL_DEATHS[cost];
    var fatalLosses = cLosses.filter(function (d) { return d.deaths >= fatal; });

    var costMetrics = [];
    [['与ダメージ', 'dmg_given'], ['被ダメージ', 'dmg_taken'], ['撃墜', 'kills'], ['被撃墜', 'deaths']].forEach(function (pair) {
      var mLabel = pair[0], key = pair[1];
      var wV = jsAvg(cWins.map(function (d) { return d[key]; }));
      var lV = jsAvg(cLosses.map(function (d) { return d[key]; }));
      costMetrics.push({ label: mLabel, win_avg: round1(wV), loss_avg: round1(lV), diff: round1(wV - lV) });
    });
    var cWEff = jsDmgEfficiency(cWins);
    var cLEff = jsDmgEfficiency(cLosses);
    costMetrics.push({ label: '与被ダメ比', win_avg: round3(cWEff), loss_avg: round3(cLEff), diff: round3(cWEff - cLEff) });

    costPatterns.push({
      cost: cost,
      cost_label: COST_LABEL[cost],
      matches: data.length,
      win_rate: round1(jsWinRate(data)),
      metrics: costMetrics,
      fatal_deaths: fatal,
      fatal_loss_count: fatalLosses.length,
      fatal_loss_total: cLosses.length,
      fatal_loss_rate: cLosses.length ? Math.round(fatalLosses.length / cLosses.length * 100) : 0,
    });
  });

  return { metrics: metrics, tips: [], cost_patterns: costPatterns };
}

// 敵機ごとに試合をまとめる。相手2機が同じ機体でも1試合は1回だけ数える
export function groupByEnemy(matches) {
  var byEnemy = {};
  matches.forEach(function (m) {
    var second = m.opponent2_ms === m.opponent1_ms ? '' : m.opponent2_ms;
    [m.opponent1_ms, second].forEach(function (ems) {
      if (!ems) return;
      if (!byEnemy[ems]) byEnemy[ems] = [];
      byEnemy[ems].push(m);
    });
  });
  return byEnemy;
}

export function computeEnemyMatchup(matches, minMatches) {
  if (minMatches === undefined) minMatches = 3;
  var enemyStats = groupByEnemy(matches);

  var results = [];
  Object.keys(enemyStats).forEach(function (ms) {
    var ms_matches = enemyStats[ms];
    if (ms_matches.length >= minMatches) {
      var wr = jsWinRate(ms_matches);
      var eff = jsDmgEfficiency(ms_matches);
      var avgGiven = jsAvg(ms_matches.map(function (d) { return d.dmg_given; }));
      var avgTaken = jsAvg(ms_matches.map(function (d) { return d.dmg_taken; }));
      results.push({
        ms: ms,
        matches: ms_matches.length,
        win_rate: round1(wr),
        dmg_efficiency: round3(eff),
        avg_dmg_given: Math.round(avgGiven),
        avg_dmg_taken: Math.round(avgTaken),
      });
    }
  });

  var strong = results.filter(function (r) { return r.win_rate >= 60; }).sort(function (a, b) { return b.matches - a.matches; });
  var weak = results.filter(function (r) { return r.win_rate <= 40; }).sort(function (a, b) { return b.matches - a.matches; });
  var even = results.filter(function (r) { return r.win_rate > 40 && r.win_rate < 60; }).sort(function (a, b) { return b.matches - a.matches; });

  var tips = [];
  if (weak.length) {
    var highDmgTaken = weak.filter(function (r) { return r.avg_dmg_taken >= 1200; });
    if (highDmgTaken.length) {
      tips.push({ text: '負け越し（勝率40%以下）で平均被ダメが1200以上の敵機（試合数の多い順に3件まで）', details: highDmgTaken.slice(0, 3).map(function (r) { return '**' + r.ms + '** 被ダメ ' + r.avg_dmg_taken; }) });
    }
    var lowDmgGiven = weak.filter(function (r) { return r.avg_dmg_given <= 900; });
    if (lowDmgGiven.length) {
      tips.push({ text: '負け越し（勝率40%以下）で平均与ダメが900以下の敵機（試合数の多い順に3件まで）', details: lowDmgGiven.slice(0, 3).map(function (r) { return '**' + r.ms + '** 与ダメ ' + r.avg_dmg_given; }) });
    }
  }

  return { strong: strong, weak: weak, even: even, tips: tips };
}

// 階級の段。通し番号はサーバーの gradelist.BuildRankMap(Pilot 10=1 … Extreme 1=40、∞=41)
export var OPPONENT_GRADE_BANDS = [
  { key: 'inf', label: '∞', min: 41 },
  { key: 'e1', label: 'Extreme 1〜3', min: 38 },
  { key: 'e4', label: 'Extreme 4〜6', min: 35 },
  { key: 'e7', label: 'Extreme 7〜10', min: 31 },
  { key: 'ace', label: 'Ace', min: 21 },
  { key: 'valiant', label: 'Valiant', min: 11 },
  { key: 'pilot', label: 'Pilot', min: 1 },
];
// 相方は切り替えボタンが画面幅に収まるよう粗く分ける
var PARTNER_GRADE_BANDS = [
  { key: 'inf', label: '∞', min: 41 },
  { key: 'e1', label: 'E1〜3', min: 38 },
  { key: 'e4', label: 'E4〜10', min: 31 },
  { key: 'low', label: 'Ace以下', min: 1 },
];

export function gradeBand(bands, rank) {
  if (!rank) return null;
  for (var i = 0; i < bands.length; i++) { if (rank >= bands[i].min) return bands[i].key; }
  return null;
}

// 相手2人の平均(切り捨て)の段。∞は2人とも∞のときだけになる。どちらかが不明なら null
export function opponentGradeBand(m) {
  if (!m.opponent1_grade || !m.opponent2_grade) return null;
  return gradeBand(OPPONENT_GRADE_BANDS, Math.floor((m.opponent1_grade + m.opponent2_grade) / 2));
}

function gradeRows(matches) {
  return OPPONENT_GRADE_BANDS.map(function (b) {
    var ms = matches.filter(function (m) { return opponentGradeBand(m) === b.key; });
    return { key: b.key, label: b.label, matches: ms.length, win_rate: round1(jsWinRate(ms)) };
  }).filter(function (r) { return r.matches > 0; });
}

// 相手の階級別の勝率。by_partner.all は相方の階級を問わない。相手の階級が不明な試合は unknown に数えるだけ
export function computeOpponentGrade(matches) {
  var known = matches.filter(function (m) { return opponentGradeBand(m) !== null; });
  if (!known.length) return null;
  var byPartner = { all: gradeRows(known) };
  var partners = [];
  PARTNER_GRADE_BANDS.forEach(function (b) {
    var ms = known.filter(function (m) { return gradeBand(PARTNER_GRADE_BANDS, m.partner_grade) === b.key; });
    if (!ms.length) return;
    byPartner[b.key] = gradeRows(ms);
    partners.push({ key: b.key, label: b.label, matches: ms.length });
  });
  return { by_partner: byPartner, partners: partners, unknown: matches.length - known.length };
}

// 相手2人の平均(opponentGradeBand と同じ)を、表と切り替えに収まる粗い段で分ける
function opponentCoarseBand(m) {
  if (!m.opponent1_grade || !m.opponent2_grade) return null;
  return gradeBand(PARTNER_GRADE_BANDS, Math.floor((m.opponent1_grade + m.opponent2_grade) / 2));
}

// 相手の階級の段ごとの敵機別の勝率。対策の優先順が分かるよう負けた数の多い順。minMatches 試合に届く敵機が無い段は出さない
export function computeEnemyByGrade(matches, minMatches) {
  if (minMatches === undefined) minMatches = 3;
  return PARTNER_GRADE_BANDS.map(function (b) {
    var byEnemy = groupByEnemy(matches.filter(function (m) { return opponentCoarseBand(m) === b.key; }));
    var enemies = Object.keys(byEnemy).filter(function (ms) { return byEnemy[ms].length >= minMatches; }).map(function (ms) {
      return { ms: ms, matches: byEnemy[ms].length, losses: jsWinsLosses(byEnemy[ms])[1], win_rate: round1(jsWinRate(byEnemy[ms])) };
    });
    enemies.sort(function (a, b) { return b.losses - a.losses || b.matches - a.matches || (a.ms < b.ms ? -1 : 1); });
    return { key: b.key, label: b.label, enemies: enemies };
  }).filter(function (r) { return r.enemies.length > 0; });
}

// 2軸の集計。rows・cols は {key, label} の並びで、1試合も無い行・列は落とす。cells[行][列] = {matches, win_rate}。どちらかの軸が null の試合は数えない
function crossTable(matches, rows, cols, rowOf, colOf) {
  var groups = {}, usedCols = {};
  matches.forEach(function (m) {
    var r = rowOf(m), c = colOf(m);
    if (r == null || c == null) return;
    if (!groups[r]) groups[r] = {};
    (groups[r][c] = groups[r][c] || []).push(m);
    usedCols[c] = true;
  });
  var cells = {};
  Object.keys(groups).forEach(function (r) {
    cells[r] = {};
    Object.keys(groups[r]).forEach(function (c) { cells[r][c] = { matches: groups[r][c].length, win_rate: round1(jsWinRate(groups[r][c])) }; });
  });
  var usedRows = rows.filter(function (r) { return cells[r.key]; });
  return usedRows.length ? { rows: usedRows, cols: cols.filter(function (c) { return usedCols[c.key]; }), cells: cells } : null;
}

// 相方のコスト×相手の階級
export function computePartnerCostGrade(matches) {
  var costs = [3000, 2500, 2000, 1500].map(function (c) { return { key: c, label: String(c) }; });
  return crossTable(matches, costs, PARTNER_GRADE_BANDS, function (m) { return COST_LABEL[m.partner_cost] ? m.partner_cost : null; }, opponentCoarseBand);
}

// 覚醒回数×被撃墜数。タイムラインの無い試合は覚醒回数が分からないので数えない
export function computeBurstDeaths(matches) {
  var MAX = 3;
  function axis(unit) { return [0, 1, 2, 3].map(function (n) { return { key: n, label: n + unit + (n === MAX ? '以上' : '') }; }); }
  return crossTable(matches, axis('回'), axis('落ち'),
    function (m) { return m.actions && m.actions.length ? Math.min(m.bursts || 0, MAX) : null; },
    function (m) { return m.deaths == null ? null : Math.min(m.deaths, MAX); });
}

var SESSION_GAP_MIN = 60;   // これより間が空いたら、続けて遊んだ時間を数え直す

function dateMinutes(date) { return Date.parse(date.slice(0, 10) + 'T' + (date.slice(11, 16) || '12:00') + ':00Z') / 60000; }

// 試合ごとに、始める直前の状況 {losses: 連敗数, nth: その日の何戦目か, minutes: 続けて遊んだ時間(分)} を持つ Map。
// 連敗数と何戦目かは同じプレイ日の中で数える
export function fatigueContext(played) {
  var out = new Map(), day = null, losses = 0, nth = 0, start = 0, last = -Infinity;
  played.slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; }).forEach(function (m) {
    var d = playDay(m.date), t = dateMinutes(m.date);
    if (d !== day) { day = d; losses = 0; nth = 0; }
    if (t - last > SESSION_GAP_MIN) start = t;
    nth++;
    out.set(m, { losses: losses, nth: nth, minutes: t - start });
    losses = m.win ? 0 : losses + 1;
    last = t;
  });
  return out;
}

// 始める直前の状況ごとの勝率 {after_losses, by_nth, by_minutes}。各行は {label, matches, win_rate}。
// 状況は絞り込む前の試合(played)から数え、勝率は絞り込んだ試合(matches)だけで出す
export function computeFatigue(matches, played) {
  var ctx = fatigueContext(played);
  // bands は [下限, 見出し] の小さい順
  function rows(key, bands) {
    return bands.map(function (b, i) {
      var max = i + 1 < bands.length ? bands[i + 1][0] : Infinity;
      var ms = matches.filter(function (m) { var v = ctx.get(m)[key]; return v >= b[0] && v < max; });
      return { label: b[1], matches: ms.length, win_rate: round1(jsWinRate(ms)) };
    }).filter(function (r) { return r.matches > 0; });
  }
  return {
    after_losses: rows('losses', [[0, '直前に負けなし'], [1, '1敗の後'], [2, '2連敗の後'], [3, '3連敗の後'], [4, '4連敗以上の後']]),
    by_nth: rows('nth', [[1, '1〜5戦目'], [6, '6〜10戦目'], [11, '11〜15戦目'], [16, '16〜20戦目'], [21, '21戦目以降']]),
    by_minutes: rows('minutes', [[0, '1時間未満'], [60, '1時間台'], [120, '2時間台'], [180, '3時間以上']]),
  };
}

export function computePartner(matches, minMatches) {
  if (minMatches === undefined) minMatches = 3;
  var partnerStats = {};
  matches.forEach(function (d) {
    var pms = d.partner_ms;
    if (!pms) return;
    if (!partnerStats[pms]) partnerStats[pms] = [];
    partnerStats[pms].push(d);
  });

  var results = [];
  Object.keys(partnerStats).forEach(function (ms) {
    var ms_matches = partnerStats[ms];
    if (ms_matches.length >= minMatches) {
      results.push({
        ms: ms,
        matches: ms_matches.length,
        win_rate: round1(jsWinRate(ms_matches)),
        dmg_efficiency: round3(jsDmgEfficiency(ms_matches)),
      });
    }
  });
  results.sort(function (a, b) { return b.matches - a.matches; });
  return results;
}

export function computeCostPair(matches, minMatches) {
  if (minMatches === undefined) minMatches = 3;
  var pairs = {};
  matches.forEach(function (d) {
    var msName = d.ms || '(不明)';
    var partnerCost = d.partner_cost || 0;
    if (msName && partnerCost) {
      var key = msName + ' + ' + partnerCost;
      if (!pairs[key]) pairs[key] = [];
      pairs[key].push(d);
    }
  });

  var results = [];
  Object.keys(pairs).forEach(function (pair) {
    var ms_matches = pairs[pair];
    if (ms_matches.length >= minMatches) {
      results.push({
        pair: pair,
        matches: ms_matches.length,
        win_rate: round1(jsWinRate(ms_matches)),
        dmg_efficiency: round3(jsDmgEfficiency(ms_matches)),
      });
    }
  });
  results.sort(function (a, b) { return b.matches - a.matches; });
  return results;
}

export function computeMsPair(matches, minMatches, topN) {
  if (minMatches === undefined) minMatches = 3;
  if (topN === undefined) topN = 10;
  var pairs = {};
  matches.forEach(function (d) {
    var key = d.ms + ' + ' + d.partner_ms;
    if (!pairs[key]) pairs[key] = [];
    pairs[key].push(d);
  });

  var results = [];
  Object.keys(pairs).forEach(function (pair) {
    var ms_matches = pairs[pair];
    if (ms_matches.length >= minMatches) {
      var wl = jsWinsLosses(ms_matches);
      results.push({
        pair: pair,
        matches: ms_matches.length,
        wins: wl[0],
        losses: wl[1],
        win_rate: round1(jsWinRate(ms_matches)),
        dmg_efficiency: round3(jsDmgEfficiency(ms_matches)),
      });
    }
  });

  var byWr = results.slice().sort(function (a, b) { return a.win_rate !== b.win_rate ? b.win_rate - a.win_rate : b.matches - a.matches; }).slice(0, topN);
  var byCount = results.slice().sort(function (a, b) { return a.matches !== b.matches ? b.matches - a.matches : b.win_rate - a.win_rate; }).slice(0, topN);

  return { by_win_rate: byWr, by_matches: byCount };
}

export function computeDmgContribution(matches, minMatches) {
  if (minMatches === undefined) minMatches = 3;
  var contribs = [];
  var winContribs = [];
  var loseContribs = [];
  matches.forEach(function (d) {
    var teamTotal = d.dmg_given + d.partner_dmg_given;
    if (teamTotal > 0) {
      var c = d.dmg_given / teamTotal * 100;
      contribs.push(c);
      if (d.win) { winContribs.push(c); } else { loseContribs.push(c); }
    }
  });
  var avgContrib = contribs.length ? jsAvg(contribs) : 0;
  var avgWin = winContribs.length ? jsAvg(winContribs) : 0;
  var avgLose = loseContribs.length ? jsAvg(loseContribs) : 0;

  // コスト帯別
  var costGroups = {};
  matches.forEach(function (d) {
    var cost = d.ms_cost || 0;
    if (COST_LABEL[cost]) {
      if (!costGroups[cost]) costGroups[cost] = [];
      costGroups[cost].push(d);
    }
  });

  var costData = [];
  var costKeys = Object.keys(costGroups).map(Number);
  var hasMultiple = costKeys.length > 1 || costKeys.some(function (k) { return costGroups[k].length >= minMatches; });
  if (hasMultiple) {
    costKeys.sort(function (a, b) { return b - a; }).forEach(function (cost) {
      var data = costGroups[cost];
      if (data.length < minMatches) return;
      var cAll = [], cWin = [], cLose = [];
      data.forEach(function (d) {
        var teamTotal = d.dmg_given + d.partner_dmg_given;
        if (teamTotal > 0) {
          var c = d.dmg_given / teamTotal * 100;
          cAll.push(c);
          if (d.win) { cWin.push(c); } else { cLose.push(c); }
        }
      });
      costData.push({
        cost: cost,
        cost_label: COST_LABEL[cost],
        matches: data.length,
        avg_contribution: cAll.length ? round1(jsAvg(cAll)) : 0,
        avg_win_contribution: cWin.length ? round1(jsAvg(cWin)) : 0,
        avg_lose_contribution: cLose.length ? round1(jsAvg(cLose)) : 0,
      });
    });
  }

  return {
    avg_contribution: round1(avgContrib),
    avg_win_contribution: round1(avgWin),
    avg_lose_contribution: round1(avgLose),
    by_cost: costData,
  };
}

export function computeTeamDeathsImpact(matches) {
  var valid = matches.filter(function (d) { return d.deaths != null && d.partner_deaths != null; });

  function bucket(n) { return n >= TEAM_DEATH_MAX ? TEAM_DEATH_MAX : n; }
  function label(k) { return k === TEAM_DEATH_MAX ? (k + '落ち以上') : (k + '落ち'); }

  var bySelf = {};
  valid.forEach(function (d) {
    var s = bucket(d.deaths);
    var p = bucket(d.partner_deaths);
    if (!bySelf[s]) bySelf[s] = {};
    if (!bySelf[s][p]) bySelf[s][p] = [];
    bySelf[s][p].push(d);
  });

  var groups = [];
  var selfKeys = Object.keys(bySelf).map(Number).sort(function (a, b) { return a - b; });
  selfKeys.forEach(function (s) {
    var partnerGroups = bySelf[s];
    var selfMatches = [];
    var partners = [];
    var partnerKeys = Object.keys(partnerGroups).map(Number).sort(function (a, b) { return a - b; });
    partnerKeys.forEach(function (p) {
      var pMatches = partnerGroups[p];
      selfMatches = selfMatches.concat(pMatches);
      partners.push({
        partner: p,
        partner_label: label(p),
        matches: pMatches.length,
        win_rate: round1(jsWinRate(pMatches)),
      });
    });
    groups.push({
      self: s,
      self_label: label(s),
      matches: selfMatches.length,
      win_rate: round1(jsWinRate(selfMatches)),
      partners: partners,
    });
  });

  return {
    total: valid.length,
    self_max: TEAM_DEATH_MAX,
    partner_max: TEAM_DEATH_MAX,
    groups: groups,
  };
}

export function computeSeason(matches) {
  function getSeason(dateStr) {
    var parts = dateStr.substring(0, 10).split('-');
    var year = parseInt(parts[0], 10);
    var m = parseInt(parts[1], 10);
    var startMonth, sYear;
    if (m === 12) {
      startMonth = 12; sYear = year;
    } else if (m % 2 === 0) {
      startMonth = m; sYear = year;
    } else {
      if (m === 1) { startMonth = 12; sYear = year - 1; }
      else { startMonth = m - 1; sYear = year; }
    }
    var endMonth = startMonth < 12 ? startMonth + 1 : 1;
    var endYear = startMonth < 12 ? sYear : sYear + 1;
    var name = startMonth === 12
      ? sYear + '年' + startMonth + '月-' + endYear + '年' + endMonth + '月'
      : sYear + '年' + startMonth + '-' + endMonth + '月';
    // 月をゼロ埋めしない名前の文字列ソートは 10月が 2月より前に来るので数値キーで並べる
    return { name: name, sort: sYear * 100 + startMonth };
  }

  function getSeasonHalf(dateStr) {
    var m = parseInt(dateStr.substring(5, 7), 10);
    return (m === 12 || m % 2 === 0) ? '前半' : '後半';
  }

  var seasonData = {};
  var seasonHalf = {};
  var seasonSort = {};

  matches.forEach(function (d) {
    var season = getSeason(d.date);
    var s = season.name;
    var h = getSeasonHalf(d.date);
    if (!seasonData[s]) seasonData[s] = [];
    seasonData[s].push(d);
    if (seasonSort[s] === undefined) seasonSort[s] = season.sort;
    if (!seasonHalf[s]) seasonHalf[s] = {};
    if (!seasonHalf[s][h]) seasonHalf[s][h] = [];
    seasonHalf[s][h].push(d);
  });

  var results = [];
  Object.keys(seasonData).sort(function (a, b) {
    return seasonSort[a] - seasonSort[b];
  }).forEach(function (seasonName) {
    var data = seasonData[seasonName];
    var firstHalf = (seasonHalf[seasonName] && seasonHalf[seasonName]['前半']) || [];
    var secondHalf = (seasonHalf[seasonName] && seasonHalf[seasonName]['後半']) || [];

    var tips = [];
    if (firstHalf.length && secondHalf.length) {
      var fWr = jsWinRate(firstHalf);
      var sWr = jsWinRate(secondHalf);
      var diff = sWr - fWr;
      if (Math.abs(diff) >= 5) {
        if (diff > 0) {
          tips.push('後半の勝率は前半より **' + Math.round(diff) + '%** 高い');
        } else {
          tips.push('前半の勝率は後半より **' + Math.round(-diff) + '%** 高い');
        }
      }
    }

    var entry = {
      name: seasonName,
      matches: data.length,
      win_rate: round1(jsWinRate(data)),
      dmg_efficiency: round3(jsDmgEfficiency(data)),
      tips: tips,
    };
    if (firstHalf.length) {
      entry.first_half = {
        matches: firstHalf.length,
        win_rate: round1(jsWinRate(firstHalf)),
        dmg_efficiency: round3(jsDmgEfficiency(firstHalf)),
      };
    }
    if (secondHalf.length) {
      entry.second_half = {
        matches: secondHalf.length,
        win_rate: round1(jsWinRate(secondHalf)),
        dmg_efficiency: round3(jsDmgEfficiency(secondHalf)),
      };
    }
    results.push(entry);
  });

  return results;
}

export function computeBurstCount(matches) {
  var byCount = {};
  matches.forEach(function (d) {
    if (!d.actions || !d.actions.length) return;
    var count = d.bursts || 0;
    if (!byCount[count]) byCount[count] = [];
    byCount[count].push(d);
  });

  var countKeys = Object.keys(byCount).map(Number);
  if (!countKeys.length) return null;

  var results = [];
  countKeys.sort(function (a, b) { return a - b; }).forEach(function (count) {
    var bMatches = byCount[count];
    var wr = jsWinRate(bMatches);
    results.push({
      count: count,
      label: count > 0 ? count + '回' : '0回（未覚醒）',
      matches: bMatches.length,
      win_rate: round1(wr),
    });
  });

  var tips = [];
  if (byCount[2] && byCount[2].length >= 3) {
    var wr2 = jsWinRate(byCount[2]);
    var others = [];
    Object.keys(byCount).forEach(function (c) {
      if (Number(c) < 2) { others = others.concat(byCount[c]); }
    });
    if (others.length) {
      var wrOther = jsWinRate(others);
      var diff = wr2 - wrOther;
      if (Math.round(diff) > 0) {
        tips.push('2回覚醒できた試合の勝率は、覚醒1回以下の試合より **' + Math.round(diff) + '%** 高い');
      }
    }
  }

  return { by_count: results, tips: tips };
}

// タブ別KPI用の派生指標。computeBurstCount の結果から
// 「2回以上覚醒」「未覚醒(0回)」の試合数・全体の試合数・加重勝率を算出する。
// データ無し（null や空）のときは各値 null を返す。
export function burstKpi(burstCount) {
  var empty = { total: null, winRate2: null, matches2: null, winRate0: null, matches0: null };
  if (!burstCount || !burstCount.by_count || !burstCount.by_count.length) return empty;
  var byCount = burstCount.by_count;
  var total = 0;
  byCount.forEach(function (b) { total += b.matches; });
  if (total === 0) return empty;

  // 加重勝率: win_rate は各グループの割合なので試合数で重み付けして合算する
  function group(predicate) {
    var m = 0, wins = 0;
    byCount.forEach(function (b) {
      if (!predicate(b.count)) return;
      m += b.matches;
      wins += b.win_rate / 100 * b.matches;
    });
    return {
      winRate: m ? round1(wins / m * 100) : null,
      matches: m,
    };
  }

  var two = group(function (c) { return c >= 2; });
  var zero = group(function (c) { return c === 0; });
  return {
    total: total, winRate2: two.winRate, matches2: two.matches,
    winRate0: zero.winRate, matches0: zero.matches,
  };
}

// 敵機相性の要約用。強/弱/互角の合計件数と、勝率が最も低い敵機（同率は試合数の多い方、なお同じなら先頭）。
export function enemyKpi(enemyMatchup) {
  if (!enemyMatchup) return { total: 0, worst: null };
  var all = [].concat(enemyMatchup.strong || [], enemyMatchup.weak || [], enemyMatchup.even || []);
  var worst = null;
  all.forEach(function (r) {
    if (!worst || r.win_rate < worst.win_rate || (r.win_rate === worst.win_rate && r.matches > worst.matches)) worst = r;
  });
  return { total: all.length, worst: worst };
}

// タブ別KPI用。computeTimeOfDay の結果から勝率が最高/最低の時間帯を返す。
// minMatches 以上の時間帯を対象にし、該当が無ければ全時間帯にフォールバックする。
export function bestWorstHour(timeOfDay, minMatches) {
  if (minMatches === undefined) minMatches = 3;
  if (!timeOfDay || !timeOfDay.hours || !timeOfDay.hours.length) return { best: null, worst: null };
  var hours = timeOfDay.hours.filter(function (h) { return h.matches >= minMatches; });
  if (!hours.length) hours = timeOfDay.hours;
  var best = hours[0], worst = hours[0];
  hours.forEach(function (h) {
    if (h.win_rate > best.win_rate) best = h;
    if (h.win_rate < worst.win_rate) worst = h;
  });
  return { best: best, worst: worst };
}

// タブ別KPI用。computePartner の結果（試合数降順）から
// ユニーク相方数・最多相方・最高勝率相方を返す。
export function partnerKpi(partner) {
  if (!partner || !partner.length) return { count: 0, top: null, bestWinRate: null };
  var top = partner[0]; // computePartner は試合数降順ソート済み
  var best = partner[0];
  partner.forEach(function (p) {
    if (p.win_rate > best.win_rate) best = p;
  });
  return { count: partner.length, top: top, bestWinRate: best };
}

export function computeFallOrder(matches) {
  var noFall = [], firstFall = [], secondFall = [], sameTime = [];
  matches.forEach(function (d) {
    if (!d.actions || !d.actions.length) return;
    var myDeaths = jsGetDeathEvents(d.actions);
    var partnerDeaths = jsGetDeathEvents(d.partner_actions);
    if (!myDeaths.length) {
      noFall.push(d);
    } else if (!partnerDeaths.length) {
      firstFall.push(d);
    } else {
      var myFirst = myDeaths[0].action_start_sec;
      var partnerFirst = partnerDeaths[0].action_start_sec;
      if (myFirst < partnerFirst) firstFall.push(d);
      else if (myFirst > partnerFirst) secondFall.push(d);
      else sameTime.push(d);
    }
  });
  var total = noFall.length + firstFall.length + secondFall.length + sameTime.length;
  if (total === 0) return null;
  function buildStats(ms) {
    var tg = 0, tt = 0;
    ms.forEach(function (d) { tg += d.dmg_given; tt += d.dmg_taken; });
    return {
      count: ms.length,
      rate: round1(ms.length / total * 100),
      win_rate: ms.length ? round1(jsWinRate(ms)) : 0,
      avg_dmg_given: ms.length ? Math.round(jsAvg(ms.map(function (d) { return d.dmg_given; }))) : 0,
      avg_dmg_taken: ms.length ? Math.round(jsAvg(ms.map(function (d) { return d.dmg_taken; }))) : 0,
      dmg_efficiency: ms.length ? round3(tt > 0 ? tg / tt : 0) : 0,
    };
  }
  var noFallWr = noFall.length ? jsWinRate(noFall) : 0;
  var firstWr = firstFall.length ? jsWinRate(firstFall) : 0;
  var secondWr = secondFall.length ? jsWinRate(secondFall) : 0;
  var tips = [];
  if (firstFall.length && secondFall.length) {
    var diff = secondWr - firstWr;
    if (Math.abs(diff) >= 5) {
      var better = diff > 0 ? '後落ち' : '先落ち';
      var worse = diff > 0 ? '先落ち' : '後落ち';
      tips.push('**' + better + '**の試合の勝率は' + worse + 'の試合より **' + Math.round(Math.abs(diff)) + '%** 高い');
    }
  }
  var fallTotal = firstFall.length + secondFall.length + sameTime.length;
  if (firstFall.length && fallTotal > 0) {
    var firstRate = firstFall.length / fallTotal * 100;
    if (firstRate >= 60) tips.push('自機が撃墜された' + fallTotal + '試合のうち、先落ちは **' + firstFall.length + '試合**');
  }
  if (noFall.length && firstFall.length) {
    var d2 = noFallWr - firstWr;
    if (d2 >= 10) tips.push('0落ちの試合の勝率は先落ちの試合より **' + Math.round(d2) + '%** 高い');
  }
  return {
    total: total,
    no_fall: buildStats(noFall),
    first_fall: buildStats(firstFall),
    second_fall: buildStats(secondFall),
    same_time: buildStats(sameTime),
    tips: tips,
  };
}

var CONSECUTIVE_FALL_WINDOW_SEC = 15;
var FINISH_TOLERANCE_SEC = 3;

// 時刻はセンチ秒精度。浮動小数誤差で境界ちょうどが外れないよう整数に丸めて比較する
function withinSec(a, b, sec) {
  return Math.round(Math.abs(a - b) * 100) <= sec * 100;
}

// 負け試合（タイムアップ除く）で試合終了時刻に重なる最後の撃墜を、試合を終わらせた撃墜とみなす。
function findFinishingDeath(d, deaths) {
  if (d.win || !d.game_end_sec || isTimeUp(d) || !deaths.length) return null;
  var last = deaths.reduce(function (a, b) { return b.action_start_sec > a.action_start_sec ? b : a; });
  return withinSec(last.action_start_sec, d.game_end_sec, FINISH_TOLERANCE_SEC) ? last : null;
}

// 1試合の順落ち（自機・僚機が順不同で15秒以内に撃墜）の撃墜ペア [自機, 僚機] を返す。チーム0落ちは null
export function consecutiveFallPairs(d) {
  var myDeaths = jsGetDeathEvents(d.actions);
  var partnerDeaths = jsGetDeathEvents(d.partner_actions);
  if (!myDeaths.length && !partnerDeaths.length) return null;
  var pairs = [];
  myDeaths.forEach(function (m) {
    partnerDeaths.forEach(function (p) {
      if (withinSec(p.action_start_sec, m.action_start_sec, CONSECUTIVE_FALL_WINDOW_SEC)) pairs.push([m, p]);
    });
  });
  return pairs;
}

// 順落ちを、試合継続（mid）／そのまま負け（finish）／なしに分類する。チーム0落ちは対象外。
export function computeConsecutiveFall(matches) {
  var midFall = [], finishFall = [], noFall = [];
  matches.forEach(function (d) {
    var pairs = consecutiveFallPairs(d);
    if (!pairs) return;
    var finishing = findFinishingDeath(d, jsGetDeathEvents(d.actions).concat(jsGetDeathEvents(d.partner_actions)));
    var mid = false, finish = false;
    pairs.forEach(function (pair) {
      if (pair[0] === finishing || pair[1] === finishing) finish = true;
      else mid = true;
    });
    (mid ? midFall : finish ? finishFall : noFall).push(d);
  });
  var total = midFall.length + finishFall.length + noFall.length;
  if (total === 0) return null;
  function buildStats(ms) {
    return {
      count: ms.length,
      rate: round1(ms.length / total * 100),
      win_rate: ms.length ? round1(jsWinRate(ms)) : 0,
      dmg_efficiency: ms.length ? round3(jsDmgEfficiency(ms)) : 0,
    };
  }
  return {
    total: total,
    window_sec: CONSECUTIVE_FALL_WINDOW_SEC,
    mid_fall: buildStats(midFall),
    finish_fall: buildStats(finishFall),
    no_fall: buildStats(noFall),
  };
}

// 自機と僚機の被撃墜の間隔(秒)の区間。max は「以下」。最後は残り全部
var FALL_GAP_BANDS = [{ max: 5, label: '5秒以内' }, { max: 10, label: '5〜10秒' }, { max: 15, label: '10〜15秒' }, { max: 30, label: '15〜30秒' }, { max: Infinity, label: '30秒超' }];

// 自機と僚機の被撃墜のうち最も近い組の間隔別の勝率。試合を終わらせた撃墜は必ず負けになるので組に入れない(#419)
export function computeFallGap(matches) {
  var groups = FALL_GAP_BANDS.map(function () { return []; });
  matches.forEach(function (d) {
    var my = jsGetDeathEvents(d.actions), partner = jsGetDeathEvents(d.partner_actions);
    var finishing = findFinishingDeath(d, my.concat(partner));
    var min = null;
    my.forEach(function (m) {
      partner.forEach(function (p) {
        if (m === finishing || p === finishing) return;
        var gap = Math.round(Math.abs(m.action_start_sec - p.action_start_sec) * 100) / 100;
        if (min === null || gap < min) min = gap;
      });
    });
    if (min !== null) groups[FALL_GAP_BANDS.findIndex(function (b) { return min <= b.max; })].push(d);
  });
  var total = groups.reduce(function (n, g) { return n + g.length; }, 0);
  if (!total) return null;
  return { total: total, bands: FALL_GAP_BANDS.map(function (b, i) {
    return { label: b.label, matches: groups[i].length, win_rate: groups[i].length ? round1(jsWinRate(groups[i])) : null };
  }) };
}

// 試合内のスコア順位(1〜4位)ごとの試合数と勝率。順位の無い旧データは数えない(#395)
export function computeScoreRank(matches) {
  function side(key) {
    var known = matches.filter(function (m) { return m[key] >= 1 && m[key] <= 4; });
    return { total: known.length, ranks: [1, 2, 3, 4].map(function (r) {
      var ms = known.filter(function (m) { return m[key] === r; });
      return { rank: r, matches: ms.length, win_rate: ms.length ? round1(jsWinRate(ms)) : null };
    }) };
  }
  var mine = side('score_ranking'), partner = side('partner_score_ranking');
  return mine.total || partner.total ? { mine: mine, partner: partner } : null;
}

// 覚醒発動時の被撃墜数で分類する。1機目に覚醒できた試合ほど勝率が高い傾向がある。
export function computeBurstTiming(matches) {
  var categories = {};
  var total = 0;
  var late = [];
  matches.forEach(function (d) {
    if (!d.actions || !d.actions.length) return;
    var bursts = jsGetBurstEvents(d.actions).slice()
      .sort(function (a, b) { return a.action_start_sec - b.action_start_sec; });
    var deaths = jsGetDeathEvents(d.actions).slice()
      .sort(function (a, b) { return a.action_start_sec - b.action_start_sec; });
    if (!bursts.length) return;
    total++;
    var seen = {};
    bursts.forEach(function (burst) {
      var deathsBefore = 0;
      for (var i = 0; i < deaths.length; i++) {
        if (deaths[i].action_start_sec < burst.action_start_sec) deathsBefore++;
        else break;
      }
      var label = deathsBefore === 0 ? '1機目'
        : deathsBefore === 1 ? '2機目' : '3機目';
      if (!seen[label]) {
        seen[label] = true;
        if (!categories[label]) categories[label] = [];
        categories[label].push(d);
      }
    });
    if (!seen['1機目']) late.push(d);
  });
  if (total === 0) return null;
  var order = ['1機目', '2機目', '3機目'];
  var byTiming = order.filter(function (l) { return categories[l]; }).map(function (l) {
    var ms = categories[l];
    return {
      label: l,
      count: ms.length,
      rate: round1(ms.length / total * 100),
      win_rate: ms.length ? round1(jsWinRate(ms)) : 0,
    };
  });
  var tips = [];
  // 表の各段は1試合が複数段に入るので、助言は初覚醒の時期で重ならない2群に分けて比べる
  var pre = categories['1機目'];
  if (pre && pre.length >= 3 && late.length >= 3) {
    var diff = jsWinRate(pre) - jsWinRate(late);
    if (diff >= 5) {
      tips.push('1機目に覚醒できた試合の勝率は、初覚醒が2機目以降の試合より **' + Math.round(diff) + '%** 高い');
    }
  }
  return {
    total: total,
    by_timing: byTiming,
    tips: tips,
  };
}

// F/S/E覚醒の使用傾向を分析する。発動数の比率（使用率）とタイプ別の勝率を集計する。
var BURST_TYPES = [
  { action: 'exbst-f', key: 'F', label: 'F覚醒' },
  { action: 'exbst-s', key: 'S', label: 'S覚醒' },
  { action: 'exbst-e', key: 'E', label: 'E覚醒' },
];

export function computeBurstType(matches) {
  var stat = {};
  BURST_TYPES.forEach(function (t) { stat[t.action] = { count: 0, matches: [] }; });
  var totalBursts = 0;
  matches.forEach(function (d) {
    if (!d.actions || !d.actions.length) return;
    var seen = {};
    d.actions.forEach(function (a) {
      if (!stat[a.action]) return;
      stat[a.action].count++;
      totalBursts++;
      if (!seen[a.action]) { seen[a.action] = true; stat[a.action].matches.push(d); }
    });
  });
  if (totalBursts === 0) return null;
  var byType = BURST_TYPES.map(function (t) {
    var s = stat[t.action];
    return {
      key: t.key,
      label: t.label,
      count: s.count,
      rate: round1(s.count / totalBursts * 100),
      matches: s.matches.length,
      win_rate: s.matches.length ? round1(jsWinRate(s.matches)) : 0,
    };
  }).filter(function (t) { return t.count > 0; });
  var tips = [];
  var eligible = byType.filter(function (t) { return t.matches >= 5; });
  if (eligible.length >= 2) {
    var byWin = eligible.slice().sort(function (a, b) { return b.win_rate - a.win_rate; });
    var best = byWin[0], worst = byWin[byWin.length - 1];
    if (best.win_rate - worst.win_rate >= 5) {
      tips.push('5試合以上で使った覚醒タイプのうち、勝率が最も高いのは **' + best.label + '**（' + best.win_rate + '%）、最も低いのは **' + worst.label + '**（' + worst.win_rate + '%）');
    }
  }
  return { total_bursts: totalBursts, by_type: byType, tips: tips };
}

function splitByWinRate(groups) {
  return groups.filter(function (g) { return g.ms.length; }).map(function (g) {
    return { key: g.key, label: g.label, matches: g.ms.length, win_rate: round1(jsWinRate(g.ms)) };
  });
}

// 自分と相手の両方がOLスタンバイになった試合を前後で分ける。片方だけの試合は勝敗がほぼ決まっているので除く。
var OVERLIMIT_ORDERS = [
  { key: 'first', label: '相手より先' },
  { key: 'same', label: '相手と同時' },
  { key: 'after', label: '相手より後' },
];

function firstOverlimitSec(actions) {
  var secs = (actions || []).filter(function (a) { return a.action === 'ov'; }).map(function (a) { return a.action_start_sec; });
  return secs.length ? Math.min.apply(null, secs) : null;
}

export function computeOverlimit(matches) {
  var orders = { first: [], same: [], after: [] };
  var total = 0;
  matches.forEach(function (d) {
    var mine = firstOverlimitSec(d.actions);
    var theirs = [firstOverlimitSec(d.opponent1_actions), firstOverlimitSec(d.opponent2_actions)]
      .filter(function (s) { return s != null; });
    if (mine == null || !theirs.length) return;
    total++;
    var enemy = Math.min.apply(null, theirs);
    orders[mine < enemy ? 'first' : mine > enemy ? 'after' : 'same'].push(d);
  });
  if (total === 0) return null;
  var byOrder = splitByWinRate(OVERLIMIT_ORDERS.map(function (o) { return { key: o.key, label: o.label, ms: orders[o.key] }; }));
  return { total: total, by_order: byOrder };
}

function burstSpans(actions) {
  return jsGetBurstEvents(actions).filter(function (b) { return b.action_end_sec > b.action_start_sec; });
}

// 自機と僚機の両方が覚醒した試合を、クロスバースト（覚醒の時間が重なること）の有無で分ける。接するだけは含めない。
export function computeBurstCross(matches) {
  var crossed = [], apart = [];
  matches.forEach(function (d) {
    var mine = burstSpans(d.actions), partner = burstSpans(d.partner_actions);
    if (!mine.length || !partner.length) return;
    var hit = mine.some(function (a) {
      return partner.some(function (b) { return a.action_start_sec < b.action_end_sec && b.action_start_sec < a.action_end_sec; });
    });
    (hit ? crossed : apart).push(d);
  });
  if (!crossed.length && !apart.length) return null;
  return {
    total: crossed.length + apart.length,
    by_cross: splitByWinRate([{ key: 'crossed', label: 'クロスバーストあり', ms: crossed }, { key: 'apart', label: 'クロスバーストなし', ms: apart }]),
  };
}

var BURST_END_WINDOW_SEC = 10;

// 覚醒中の撃墜か。試合終了時刻は秒で切り捨てられるため、終了まで続いた覚醒は1秒後ろまで含める
function fellDuring(d, burst, death) {
  var end = burst.action_end_sec === d.game_end_sec ? burst.action_end_sec + 1 : burst.action_end_sec;
  return death.action_start_sec >= burst.action_start_sec && death.action_start_sec <= end;
}

// 覚醒した試合を、覚醒が切れた直後の被撃墜・覚醒中の被撃墜・どちらもなしに分ける。両方ある試合は切れた直後に入れる。
export function computeBurstEndDeath(matches) {
  var after = [], during = [], none = [];
  matches.forEach(function (d) {
    var bursts = burstSpans(d.actions);
    if (!bursts.length) return;
    var deaths = jsGetDeathEvents(d.actions);
    var inBurst = deaths.filter(function (x) { return bursts.some(function (b) { return fellDuring(d, b, x); }); });
    // 撃墜で終わった覚醒は「切れた」に数えない
    var expired = bursts.filter(function (b) { return !inBurst.some(function (x) { return fellDuring(d, b, x); }); });
    var hit = deaths.some(function (x) {
      return inBurst.indexOf(x) < 0 && expired.some(function (b) {
        return x.action_start_sec > b.action_end_sec && withinSec(x.action_start_sec, b.action_end_sec, BURST_END_WINDOW_SEC);
      });
    });
    (hit ? after : inBurst.length ? during : none).push(d);
  });
  var total = after.length + during.length + none.length;
  if (!total) return null;
  return {
    total: total,
    window_sec: BURST_END_WINDOW_SEC,
    by_death: splitByWinRate([
      { key: 'after', label: '切れた直後に被撃墜', ms: after },
      { key: 'during', label: '覚醒中に被撃墜', ms: during },
      { key: 'none', label: 'どちらもなし', ms: none },
    ]),
  };
}

// 試合時間を30秒刻みで区分する。タイムアップは時間の区分に混ぜず独立させる。
var DURATION_STEP_SEC = 30;

export function computeGameDuration(matches) {
  var data = matches.filter(function (d) { return d.game_end_sec > 0; });
  if (!data.length) return null;
  var bins = {};
  var timeUp = [];
  data.forEach(function (d) {
    if (isTimeUp(d)) { timeUp.push(d); return; }
    var start = Math.floor(d.game_end_sec / DURATION_STEP_SEC) * DURATION_STEP_SEC;
    (bins[start] = bins[start] || []).push(d);
  });
  var byDuration = Object.keys(bins).map(Number).sort(function (a, b) { return a - b; }).map(function (start) {
    var ms = bins[start];
    return { label: start + '〜' + (Math.min(start + DURATION_STEP_SEC, TIMEUP_SEC) - 1) + '秒', matches: ms.length, win_rate: round1(jsWinRate(ms)) };
  });
  if (timeUp.length) byDuration.push({ label: 'タイムアップ', matches: timeUp.length, win_rate: round1(jsWinRate(timeUp)) });
  var avgSec = function (win) {
    var secs = data.filter(function (d) { return !!d.win === win; }).map(function (d) { return d.game_end_sec; });
    return secs.length ? round1(jsAvg(secs)) : null;
  };
  return { total: data.length, by_duration: byDuration, avg_win_sec: avgSec(true), avg_lose_sec: avgSec(false) };
}

export function computeFixedPartners(matches, tagPartners) {
  if (!tagPartners || !tagPartners.length) {
    return { notice: 'タッグ情報が見つかりませんでした。フレンドを登録してタッグを組むと、固定相方の詳細分析が利用できます。', partners: [] };
  }
  // player_name -> team_name（team_nameは空文字の場合あり）
  var teamOf = {};
  tagPartners.forEach(function (tp) { teamOf[tp.player_name] = tp.team_name; });
  // 相方の試合をグループ化する。チーム名があれば同一チームで統合し（このゲームは名前が可変
  // のため、名前変更をまたいで同一相方として扱える）、チーム名が未設定（空 or デフォルトの
  // NO_NAME_TAG）の相方は別々の相方なので統合せずプレイヤー名ごとに集計する。
  var NO_NAME_TAG = 'NO_NAME_TAG';
  var fixedMatches = {};   // key -> matches[]
  matches.forEach(function (d) {
    // タッグ登録済みの相手とシャッフルで偶然組んだ試合は固定に数えない（形式不明の試合は従来どおり）
    if (d.mode === 'shuffle') return;
    if (!Object.prototype.hasOwnProperty.call(teamOf, d.partner_name)) return;
    var team = teamOf[d.partner_name];
    var named = team && team !== NO_NAME_TAG;
    var key = named ? 'team:' + team : 'player:' + d.partner_name;
    if (!fixedMatches[key]) fixedMatches[key] = [];
    fixedMatches[key].push(d);
  });
  var partnerKeys = Object.keys(fixedMatches).sort(function (a, b) { return fixedMatches[b].length - fixedMatches[a].length; });
  if (!partnerKeys.length) return { partners: [] };

  var results = [];
  partnerKeys.forEach(function (key) {
    var data = fixedMatches[key];
    var n = data.length;
    // 表示名は最新の試合で使われていた相方のプレイヤー名（名前が可変のため最新を採用）
    var latestName = data[0].partner_name, latestDate = data[0].date;
    data.forEach(function (d) { if (d.date > latestDate) { latestDate = d.date; latestName = d.partner_name; } });
    // チームで統合したエントリはチーム名も併記する（キーは 'team:' + チーム名）
    var teamName = key.indexOf('team:') === 0 ? key.slice(5) : '';
    var wl = jsWinsLosses(data);
    var w = wl[0], l = wl[1];
    var wr = w / n * 100;

    var myTg = 0, myTt = 0;
    data.forEach(function (d) { myTg += d.dmg_given; myTt += d.dmg_taken; });
    var myEff = myTt > 0 ? myTg / myTt : 0;
    var myAvgGiven = jsAvg(data.map(function (d) { return d.dmg_given; }));
    var myAvgTaken = jsAvg(data.map(function (d) { return d.dmg_taken; }));
    var myTotalKills = 0, myTotalDeaths = 0;
    data.forEach(function (d) { myTotalKills += d.kills; myTotalDeaths += d.deaths; });
    var myKd = myTotalDeaths > 0 ? myTotalKills / myTotalDeaths : 0;
    var myAvgEx = jsAvg(data.map(function (d) { return d.ex_dmg; }));
    var myBursts = jsAvgBursts(data);

    var pTg = 0, pTt = 0, pTk = 0, pTd = 0;
    data.forEach(function (d) { pTg += d.partner_dmg_given; pTt += d.partner_dmg_taken; pTk += d.partner_kills; pTd += d.partner_deaths; });
    var pEff = pTt > 0 ? pTg / pTt : 0;
    var pAvgGiven = jsAvg(data.map(function (d) { return d.partner_dmg_given; }));
    var pAvgTaken = jsAvg(data.map(function (d) { return d.partner_dmg_taken; }));
    var pAvgKills = jsAvg(data.map(function (d) { return d.partner_kills; }));
    var pAvgDeaths = jsAvg(data.map(function (d) { return d.partner_deaths; }));
    var pKd = pTd > 0 ? pTk / pTd : 0;
    var pAvgEx = jsAvg(data.map(function (d) { return d.partner_ex_dmg; }));
    var pBurstCounts = data.filter(function (d) { return d.partner_actions && d.partner_actions.length; }).map(function (d) { return jsGetBurstEvents(d.partner_actions).length; });
    var pBursts = pBurstCounts.length ? jsAvg(pBurstCounts) : null;

    var partnerMsMap = {};
    data.forEach(function (d) {
      if (!partnerMsMap[d.partner_ms]) partnerMsMap[d.partner_ms] = [];
      partnerMsMap[d.partner_ms].push(d);
    });
    var msBreakdown = [];
    var msKeys = Object.keys(partnerMsMap);
    if (msKeys.length > 1 || msKeys.some(function (k) { return partnerMsMap[k].length >= 2; })) {
      msKeys.sort(function (a, b) { return partnerMsMap[b].length - partnerMsMap[a].length; }).forEach(function (ms) {
        var msList = partnerMsMap[ms];
        var msPTg = 0, msPTt = 0;
        msList.forEach(function (d) { msPTg += d.partner_dmg_given; msPTt += d.partner_dmg_taken; });
        msBreakdown.push({
          ms: ms,
          matches: msList.length,
          win_rate: round1(jsWinRate(msList)),
          partner_dmg_efficiency: round3(msPTt > 0 ? msPTg / msPTt : 0),
        });
      });
    }

    var winData = data.filter(function (d) { return d.win; });
    var lossData = data.filter(function (d) { return !d.win; });
    function avgOf(key, rows) { return rows.length ? jsAvg(rows.map(function (d) { return d[key]; })) : 0; }
    function kdOf(kKey, dKey, rows) { var tk = 0, td = 0; rows.forEach(function (d) { tk += d[kKey]; td += d[dKey]; }); return td > 0 ? tk / td : 0; }
    function effOf(gKey, tKey, rows) { var tg2 = 0, tt2 = 0; rows.forEach(function (d) { tg2 += d[gKey]; tt2 += d[tKey]; }); return tt2 > 0 ? tg2 / tt2 : 0; }
    function burstsOf(actKey, rows) {
      var c = rows.filter(function (d) { return d[actKey] && d[actKey].length; }).map(function (d) { return jsGetBurstEvents(d[actKey]).length; });
      return c.length ? jsAvg(c) : null;
    }
    function rnd(v, nd) { if (v == null) return null; var f = Math.pow(10, nd); return Math.round(v * f) / f; }
    function makeWlMetrics(gKey, tKey, kKey, dKey, exKey, actKey) {
      var metrics = [];
      function add(label, wv, lv, nd) { metrics.push({ label: label, win_avg: rnd(wv, nd), loss_avg: rnd(lv, nd) }); }
      add('平均与ダメージ', avgOf(gKey, winData), avgOf(gKey, lossData), 1);
      add('平均被ダメージ', avgOf(tKey, winData), avgOf(tKey, lossData), 1);
      add('与被ダメ比', effOf(gKey, tKey, winData), effOf(gKey, tKey, lossData), 3);
      add('平均撃墜', avgOf(kKey, winData), avgOf(kKey, lossData), 2);
      add('平均被撃墜', avgOf(dKey, winData), avgOf(dKey, lossData), 2);
      add('K/D比', kdOf(kKey, dKey, winData), kdOf(kKey, dKey, lossData), 2);
      add('平均EXダメージ', avgOf(exKey, winData), avgOf(exKey, lossData), 1);
      add('平均覚醒回数', burstsOf(actKey, winData), burstsOf(actKey, lossData), 2);
      return { metrics: metrics };
    }
    var myWl = makeWlMetrics('dmg_given', 'dmg_taken', 'kills', 'deaths', 'ex_dmg', 'actions');
    var partnerWl = makeWlMetrics('partner_dmg_given', 'partner_dmg_taken', 'partner_kills', 'partner_deaths', 'partner_ex_dmg', 'partner_actions');

    var entry = {
      partner_name: latestName,
      matches: n, wins: w, losses: l,
      win_rate: round1(wr),
      my_stats: {
        avg_dmg_given: Math.round(myAvgGiven), avg_dmg_taken: Math.round(myAvgTaken),
        dmg_efficiency: round3(myEff),
        avg_kills: round2(jsAvg(data.map(function (d) { return d.kills; }))),
        avg_deaths: round2(jsAvg(data.map(function (d) { return d.deaths; }))),
        kd_ratio: round2(myKd), avg_ex_dmg: Math.round(myAvgEx),
        avg_bursts: myBursts != null ? round2(myBursts) : null,
      },
      partner_stats: {
        avg_dmg_given: Math.round(pAvgGiven), avg_dmg_taken: Math.round(pAvgTaken),
        dmg_efficiency: round3(pEff),
        avg_kills: round2(pAvgKills), avg_deaths: round2(pAvgDeaths),
        kd_ratio: round2(pKd), avg_ex_dmg: Math.round(pAvgEx),
        avg_bursts: pBursts != null ? round2(pBursts) : null,
      },
      my_win_loss_pattern: myWl,
      partner_win_loss_pattern: partnerWl,
      partner_ms_breakdown: msBreakdown,
      tips: [],
    };
    // 表示は「最新プレイヤー名 【チーム名】」。チーム未統合の相方にはデフォルトのチーム名（NO_NAME_TAG）を付ける。
    entry.team_name = teamName || NO_NAME_TAG;
    results.push(entry);
  });
  return { partners: results };
}

export function computeShareData(matches) {
  if (!matches.length) return [];
  var msGroups = {};
  matches.forEach(function (m) {
    if (!msGroups[m.ms]) msGroups[m.ms] = [];
    msGroups[m.ms].push(m);
  });
  var topMs = Object.keys(msGroups).sort(function (a, b) { return msGroups[b].length - msGroups[a].length; })[0];
  if (!topMs) return [];

  var items = [];
  items.push({ type: 'top_ms', ms: topMs, count: msGroups[topMs].length });

  var topData = msGroups[topMs];
  var enemyStats = groupByEnemy(topData);

  var bestEnemy = null, worstEnemy = null;
  Object.keys(enemyStats).forEach(function (ems) {
    var ms = enemyStats[ems];
    if (ms.length < 3) return;
    var wr = jsWinRate(ms);
    if (!bestEnemy || wr > bestEnemy.wr) bestEnemy = { enemy: ems, wr: wr, count: ms.length };
    if (!worstEnemy || wr < worstEnemy.wr) worstEnemy = { enemy: ems, wr: wr, count: ms.length };
  });
  if (bestEnemy && bestEnemy.wr >= 60) {
    items.push({ type: 'strong_enemy', enemy: bestEnemy.enemy, wr: Math.round(bestEnemy.wr), count: bestEnemy.count });
  }
  if (worstEnemy && worstEnemy.wr <= 40) {
    items.push({ type: 'weak_enemy', enemy: worstEnemy.enemy, wr: Math.round(worstEnemy.wr), count: worstEnemy.count });
  }

  if (topData.length >= 3) {
    items.push({ type: 'dmg_efficiency', ms: topMs, value: round3(jsDmgEfficiency(topData)) });
  }
  return items;
}

export function computeMsSummary(matches) {
  var msGroups = {};
  matches.forEach(function (m) {
    if (!m.ms) return;
    if (!msGroups[m.ms]) msGroups[m.ms] = [];
    msGroups[m.ms].push(m);
  });
  var summary = {};
  Object.keys(msGroups).forEach(function (ms) {
    var data = msGroups[ms];
    summary[ms] = {
      matches: data.length,
      basic_stats: computeBasicStats(data),
      win_loss_pattern: computeWinLossPattern(data),
    };
  });
  return summary;
}
