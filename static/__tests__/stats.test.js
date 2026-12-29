import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PERIOD_DAYS,
  filterByPlayDays,
  filterByMode,
  computeTimeOfDay,
  computeDayOfWeek,
  computeDailyTrend,
  computeBasicStats,
  computeWinLossPattern,
  computeEnemyMatchup,
  computeShareData,
  computePartner,
  computeCostPair,
  computeMsPair,
  computeDmgContribution,
  computeTeamDeathsImpact,
  computeSeason,
  computeBurstCount,
  computeFallOrder,
  computeConsecutiveFall,
  computeFallGap,
  computeScoreRank,
  computeBurstTiming,
  computeBurstType,
  computeBurstCross,
  computeBurstEndDeath,
  computeOverlimit,
  computeGameDuration,
  computeFixedPartners,
  computeOpponentGrade,
  computeEnemyByGrade,
  computePartnerCostGrade,
  computeBurstDeaths,
  computeFatigue,
  opponentGradeBand,
  burstKpi,
  enemyKpi,
  bestWorstHour,
  partnerKpi,
} from '../analysis/stats.js';
import { compareToday } from '../analysis/today.js';

function makeMatch(overrides) {
  return Object.assign({
    date: '2025-06-15 14:30',
    win: true,
    ms: 'ガンダム',
    ms_cost: 3000,
    dmg_given: 1000,
    dmg_taken: 800,
    kills: 2,
    deaths: 1,
    ex_dmg: 150,
    bursts: 2,
    score: 500,
    actions: [],
    partner_actions: [],
    partner_ms: 'ザク',
    partner_cost: 2000,
    partner_name: 'パートナー',
    partner_dmg_given: 900,
    partner_dmg_taken: 700,
    partner_kills: 1,
    partner_deaths: 1,
    partner_ex_dmg: 100,
    opponent1_ms: 'シャアザク',
    opponent2_ms: 'ゲルググ',
  }, overrides);
}

function makeMatches(count, overrides) {
  var result = [];
  for (var i = 0; i < count; i++) {
    result.push(makeMatch(typeof overrides === 'function' ? overrides(i) : overrides));
  }
  return result;
}

// --- PERIOD_DAYS ---

describe('PERIOD_DAYS', function () {
  it('has expected keys and values', function () {
    assert.equal(PERIOD_DAYS['90d'], 90);
    assert.equal(PERIOD_DAYS['7d'], 7);
    assert.equal(PERIOD_DAYS['1d'], 1);
  });
});

// --- filterByPlayDays ---

describe('filterByPlayDays', function () {
  it('returns empty for empty input', function () {
    assert.deepEqual(filterByPlayDays([], 3), []);
  });

  it('filters to most recent N play days', function () {
    var matches = [
      makeMatch({ date: '2025-06-15 10:00' }),
      makeMatch({ date: '2025-06-15 14:00' }),
      makeMatch({ date: '2025-06-14 10:00' }),
      makeMatch({ date: '2025-06-13 10:00' }),
    ];
    var filtered = filterByPlayDays(matches, 2);
    assert.equal(filtered.length, 3);
    assert.ok(filtered.every(function (m) { return m.date.startsWith('2025-06-15') || m.date.startsWith('2025-06-14'); }));
  });

  it('0〜5時の試合を前日のプレイ日に数え、ホームの今日と件数が一致する(#517)', function () {
    var matches = ['2025-06-16 04:59', '2025-06-15 23:00', '2025-06-15 05:00', '2025-06-15 04:59', '2025-06-14 20:00'].map(function (d) { return makeMatch({ date: d }); });
    var one = filterByPlayDays(matches, 1);
    assert.deepEqual(one.map(function (m) { return m.date; }), ['2025-06-16 04:59', '2025-06-15 23:00', '2025-06-15 05:00']);
    assert.equal(compareToday(matches, new Date('2025-06-16T04:00:00+09:00')).today.matches, one.length);
    assert.equal(filterByPlayDays(matches, 2).length, 5);
    assert.deepEqual(computeDailyTrend(matches).days.map(function (d) { return [d.date, d.matches]; }), [['06/14', 2], ['06/15', 3]]);
  });

  it('returns all when days exceeds unique dates', function () {
    var matches = [makeMatch({ date: '2025-06-15 10:00' })];
    assert.equal(filterByPlayDays(matches, 100).length, 1);
  });
});

// --- computeTimeOfDay ---

describe('computeTimeOfDay', function () {
  it('groups matches by hour', function () {
    var matches = [
      makeMatch({ date: '2025-06-15 14:30' }),
      makeMatch({ date: '2025-06-15 14:45' }),
      makeMatch({ date: '2025-06-15 20:00', win: false }),
    ];
    var result = computeTimeOfDay(matches);
    assert.ok(Array.isArray(result.hours));
    var h14 = result.hours.find(function (h) { return h.hour === 14; });
    assert.ok(h14);
    assert.equal(h14.matches, 2);
    assert.equal(h14.win_rate, 100);
  });

  it('returns tips array', function () {
    var result = computeTimeOfDay([makeMatch()]);
    assert.ok(Array.isArray(result.tips));
  });
});

// --- computeDayOfWeek ---

describe('computeDayOfWeek', function () {
  it('separates weekday and weekend', function () {
    var matches = [
      makeMatch({ date: '2025-06-16 10:00' }), // Monday
      makeMatch({ date: '2025-06-14 10:00' }), // Saturday
    ];
    var result = computeDayOfWeek(matches);
    assert.equal(result.weekday.matches, 1);
    assert.equal(result.weekend.matches, 1);
    assert.ok(Array.isArray(result.days));
  });

  it('generates tips for large win rate diff', function () {
    var matches = [];
    for (var i = 0; i < 10; i++) matches.push(makeMatch({ date: '2025-06-16 10:00', win: true })); // Mon wins
    for (var i = 0; i < 10; i++) matches.push(makeMatch({ date: '2025-06-14 10:00', win: false })); // Sat losses
    var result = computeDayOfWeek(matches);
    assert.ok(result.tips.length > 0);
    assert.ok(result.tips[0].includes('勝率は土日より') && result.tips[0].includes('%** 高い'));
    assert.ok(!result.tips[0].includes('→'));
  });

  it('does not compare when one side has no matches', function () {
    var matches = [];
    for (var i = 0; i < 10; i++) matches.push(makeMatch({ date: '2025-06-16 10:00', win: true })); // Mon wins only
    var result = computeDayOfWeek(matches);
    assert.equal(result.tips.length, 0);
  });
});

// --- computeDailyTrend ---

describe('computeDailyTrend', function () {
  it('returns daily results sorted', function () {
    var matches = [
      makeMatch({ date: '2025-06-13 10:00', win: false }),
      makeMatch({ date: '2025-06-15 10:00', win: true }),
      makeMatch({ date: '2025-06-14 10:00', win: true }),
    ];
    var result = computeDailyTrend(matches);
    assert.ok(result.days.length >= 2);
    assert.ok(Array.isArray(result.tips));
  });

  it('年が違う同じ月日を別の日として集計し、日付順に並べる (#444)', function () {
    var matches = [
      makeMatch({ date: '2026-01-05 10:00', win: true }),
      makeMatch({ date: '2025-01-05 10:00', win: false }),
      makeMatch({ date: '2025-12-31 10:00', win: true }),
      makeMatch({ date: '2026-01-05 12:00', win: true }),
    ];
    var days = computeDailyTrend(matches).days;
    assert.deepEqual(days.map(function (d) { return d.date; }), ['01/05', '12/31', '01/05']);
    assert.deepEqual(days.map(function (d) { return d.matches; }), [1, 1, 2]);
    assert.deepEqual(days.map(function (d) { return d.sort_key; }), [20250105, 20251231, 20260105]);
  });

  it('日付指定の期間では、深夜の試合も実際の日付に数える(#517)', function () {
    var matches = ['2025-06-15 01:00', '2025-06-15 20:00'].map(function (d) { return makeMatch({ date: d }); });
    assert.deepEqual(computeDailyTrend(matches, true).days.map(function (d) { return [d.date, d.dow_name, d.matches]; }), [['06/15', '日', 2]]);
  });

});

// --- computeBasicStats ---

describe('computeBasicStats', function () {
  it('computes basic stats correctly', function () {
    var matches = [
      makeMatch({ win: true, kills: 3, deaths: 1, dmg_given: 1200, dmg_taken: 800 }),
      makeMatch({ win: false, kills: 1, deaths: 2, dmg_given: 700, dmg_taken: 1000 }),
    ];
    var result = computeBasicStats(matches);
    assert.equal(result.matches, 2);
    assert.equal(result.wins, 1);
    assert.equal(result.losses, 1);
    assert.equal(result.win_rate, 50);
    assert.equal(result.avg_dmg_given, 950);
    assert.equal(result.avg_dmg_taken, 900);
    assert.ok(result.kd_ratio > 0);
    assert.ok(Array.isArray(result.tips));
  });

  it('handles empty matches', function () {
    var result = computeBasicStats([]);
    assert.equal(result.matches, 0);
    assert.equal(result.win_rate, 0);
  });

  it('does not generate advice tips', function () {
    var matches = makeMatches(5, { dmg_given: 500, dmg_taken: 1000, kills: 0, deaths: 3 });
    var result = computeBasicStats(matches);
    assert.deepEqual(result.tips, []);
  });

  it('computes avg_bursts when actions present', function () {
    var matches = [
      makeMatch({ bursts: 2, actions: [{ action: 'exbst-f' }] }),
      makeMatch({ bursts: 1, actions: [{ action: 'exbst-s' }] }),
    ];
    var result = computeBasicStats(matches);
    assert.equal(result.avg_bursts, 1.5);
  });

  it('avg_bursts is null when no actions', function () {
    var result = computeBasicStats([makeMatch({ actions: [] })]);
    assert.equal(result.avg_bursts, null);
  });
});

// --- computeWinLossPattern ---

describe('computeWinLossPattern', function () {
  it('returns metrics comparing wins and losses', function () {
    var matches = [
      makeMatch({ win: true, dmg_given: 1200, dmg_taken: 600, kills: 3, deaths: 0, ex_dmg: 200 }),
      makeMatch({ win: false, dmg_given: 600, dmg_taken: 1100, kills: 0, deaths: 3, ex_dmg: 50 }),
    ];
    var result = computeWinLossPattern(matches);
    assert.ok(result.metrics.length >= 6);
    var dmgGiven = result.metrics.find(function (m) { return m.label === '平均与ダメージ'; });
    assert.ok(dmgGiven);
    assert.ok(dmgGiven.win_avg > dmgGiven.loss_avg);
  });

  it('includes cost patterns when data is available', function () {
    var matches = [];
    for (var i = 0; i < 5; i++) {
      matches.push(makeMatch({ win: i < 3, ms_cost: 3000 }));
    }
    var result = computeWinLossPattern(matches);
    assert.ok(result.cost_patterns.length > 0);
    assert.equal(result.cost_patterns[0].cost, 3000);
  });
});

// --- opponentGradeBand / computeOpponentGrade ---

describe('opponentGradeBand', function () {
  function band(a, b) { return opponentGradeBand(makeMatch({ opponent1_grade: a, opponent2_grade: b })); }
  it('∞ は2人とも∞のときだけ', function () {
    assert.equal(band(41, 41), 'inf');
    assert.equal(band(41, 40), 'e1');
  });
  it('2人の平均(切り捨て)で分ける', function () {
    assert.equal(band(41, 35), 'e1'); // 38
    assert.equal(band(41, 30), 'e4'); // 35.5
    assert.equal(band(31, 31), 'e7');
    assert.equal(band(30, 21), 'ace');
    assert.equal(band(20, 11), 'valiant');
    assert.equal(band(10, 1), 'pilot');
  });
  it('段の境界(クラスの変わり目と切り捨て)', function () {
    assert.equal(band(31, 30), 'ace'); // 30.5 → 30
    assert.equal(band(30, 30), 'ace');
    assert.equal(band(21, 21), 'ace');
    assert.equal(band(20, 20), 'valiant');
    assert.equal(band(11, 11), 'valiant');
    assert.equal(band(10, 10), 'pilot');
    assert.equal(band(1, 1), 'pilot');
  });
  it('どちらかが不明なら null', function () {
    assert.equal(band(41, undefined), null);
    assert.equal(band(0, 41), null);
  });
});

describe('computeOpponentGrade', function () {
  it('段ごとの勝率と、相方の階級での絞り込み・不明の件数を返す', function () {
    var matches = [
      makeMatch({ win: true, opponent1_grade: 41, opponent2_grade: 41, partner_grade: 41 }),
      makeMatch({ win: false, opponent1_grade: 41, opponent2_grade: 41, partner_grade: 35 }),
      makeMatch({ win: true, opponent1_grade: 33, opponent2_grade: 31, partner_grade: 35 }),
      makeMatch({ win: true, opponent1_grade: 33, opponent2_grade: 31 }),
      makeMatch({ win: false }),
    ];
    var r = computeOpponentGrade(matches);
    assert.equal(r.unknown, 1);
    assert.deepEqual(r.by_partner.all, [
      { key: 'inf', label: '∞', matches: 2, win_rate: 50 },
      { key: 'e7', label: 'Extreme 7〜10', matches: 2, win_rate: 100 },
    ]);
    assert.deepEqual(r.partners, [
      { key: 'inf', label: '∞', matches: 1 },
      { key: 'e4', label: 'E4〜10', matches: 2 },
    ]);
    assert.deepEqual(r.by_partner.e4.map(function (x) { return [x.key, x.win_rate]; }), [['inf', 0], ['e7', 100]]);
  });
  it('相方の段の境界', function () {
    var r = computeOpponentGrade([40, 38, 37, 31, 30, 1].map(function (p) {
      return makeMatch({ opponent1_grade: 41, opponent2_grade: 41, partner_grade: p });
    }));
    assert.deepEqual(r.partners.map(function (x) { return [x.key, x.matches]; }), [['e1', 2], ['e4', 2], ['low', 2]]);
  });
  it('相手の階級が分かる試合が無ければ null', function () {
    assert.equal(computeOpponentGrade([makeMatch({})]), null);
  });
});

// --- computeEnemyMatchup ---

describe('computeEnemyMatchup', function () {
  it('categorizes enemies into strong/weak/even', function () {
    var matches = [];
    for (var i = 0; i < 5; i++) matches.push(makeMatch({ win: true, opponent1_ms: '弱い敵', opponent2_ms: 'ザコ' }));
    for (var i = 0; i < 5; i++) matches.push(makeMatch({ win: false, opponent1_ms: '強い敵', opponent2_ms: 'ザコ' }));
    var result = computeEnemyMatchup(matches, 3);
    assert.ok(result.strong.length > 0 || result.weak.length > 0 || result.even.length > 0);
  });

  it('相手2機が同じ機体の試合を1回だけ数える(#714)', function () {
    var matches = makeMatches(5, { win: true, opponent1_ms: '同機', opponent2_ms: '同機' })
      .concat(makeMatches(5, { win: false, opponent1_ms: '同機', opponent2_ms: '別機' }));
    var r = computeEnemyMatchup(matches, 3).even.find(function (e) { return e.ms === '同機'; });
    assert.deepEqual([r.matches, r.win_rate], [10, 50]);
  });

  it('共有データの得意・苦手も同機体2機を1回だけ数える(#714)', function () {
    var matches = makeMatches(4, { win: true, opponent1_ms: '同機', opponent2_ms: '同機' });
    var strong = computeShareData(matches).find(function (i) { return i.type === 'strong_enemy'; });
    assert.deepEqual([strong.enemy, strong.count], ['同機', 4]);
  });

  it('7勝3敗は70%', function () {
    var matches = makeMatches(7, { win: true, opponent1_ms: '敵', opponent2_ms: '' })
      .concat(makeMatches(3, { win: false, opponent1_ms: '敵', opponent2_ms: '' }));
    var r = computeEnemyMatchup(matches, 3).strong[0];
    assert.deepEqual([r.matches, r.win_rate], [10, 70]);
  });

  it('respects minMatches', function () {
    var matches = [
      makeMatch({ opponent1_ms: 'レア敵', opponent2_ms: '' }),
      makeMatch({ opponent1_ms: 'レア敵', opponent2_ms: '' }),
    ];
    var result = computeEnemyMatchup(matches, 5);
    assert.equal(result.strong.length + result.weak.length + result.even.length, 0);
  });

  it('generates tips for weak enemies with high damage taken', function () {
    var matches = [];
    for (var i = 0; i < 5; i++) {
      matches.push(makeMatch({ win: false, opponent1_ms: '天敵', opponent2_ms: '', dmg_taken: 1500 }));
    }
    var result = computeEnemyMatchup(matches, 3);
    assert.ok(result.tips.length > 0);
  });
});

// --- computePartner ---

describe('computePartner', function () {
  it('groups by partner MS', function () {
    var matches = makeMatches(5, { partner_ms: 'ストライク' });
    var result = computePartner(matches, 3);
    assert.equal(result.length, 1);
    assert.equal(result[0].ms, 'ストライク');
    assert.equal(result[0].matches, 5);
  });

  it('filters below minMatches', function () {
    var matches = [makeMatch({ partner_ms: 'レア相方' })];
    assert.equal(computePartner(matches, 3).length, 0);
  });
});

// --- computeCostPair ---

describe('computeCostPair', function () {
  it('groups by MS + partner cost', function () {
    var matches = makeMatches(5, { ms: 'ガンダム', partner_cost: 2000 });
    var result = computeCostPair(matches, 3);
    assert.ok(result.length > 0);
    assert.ok(result[0].pair.includes('ガンダム'));
    assert.ok(result[0].pair.includes('2000'));
  });
});

// --- computeMsPair ---

describe('computeMsPair', function () {
  it('returns by_win_rate and by_matches', function () {
    var matches = makeMatches(5, { ms: 'ガンダム', partner_ms: 'ザク' });
    var result = computeMsPair(matches, 3);
    assert.ok(result.by_win_rate);
    assert.ok(result.by_matches);
    assert.ok(result.by_win_rate.length > 0);
  });
});

// --- computeDmgContribution ---

describe('computeDmgContribution', function () {
  it('computes average contributions', function () {
    var matches = [
      makeMatch({ dmg_given: 1000, partner_dmg_given: 1000 }),
      makeMatch({ dmg_given: 600, partner_dmg_given: 400 }),
    ];
    var result = computeDmgContribution(matches);
    assert.ok(result.avg_contribution > 0);
    assert.ok(result.avg_contribution <= 100);
  });

  it('handles zero team damage', function () {
    var matches = [makeMatch({ dmg_given: 0, partner_dmg_given: 0 })];
    var result = computeDmgContribution(matches);
    assert.equal(result.avg_contribution, 0);
  });

  it('includes cost breakdown when multiple costs', function () {
    var matches = [
      ...makeMatches(5, { ms_cost: 3000, dmg_given: 1200, partner_dmg_given: 800 }),
      ...makeMatches(5, { ms_cost: 2500, dmg_given: 800, partner_dmg_given: 1000 }),
    ];
    var result = computeDmgContribution(matches, 3);
    assert.ok(result.by_cost.length >= 2);
  });
});

// --- クロス集計 ---

function withGrade(o1, o2, over) { return makeMatch(Object.assign({ opponent1_grade: o1, opponent2_grade: o2 }, over)); }

describe('computeEnemyByGrade', function () {
  it('相手の階級の段ごとに、負けた数の多い順で返す', function () {
    var ms = [];
    for (var i = 0; i < 4; i++) ms.push(withGrade(41, 41, { win: i === 0, opponent1_ms: 'A', opponent2_ms: 'B' }));
    for (i = 0; i < 6; i++) ms.push(withGrade(41, 41, { win: i < 4, opponent1_ms: 'C', opponent2_ms: 'B' }));
    ms.push(withGrade(41, 41, { win: false, opponent1_ms: 'D', opponent2_ms: 'D' }));
    for (i = 0; i < 3; i++) ms.push(withGrade(41, 40, { win: true, opponent1_ms: 'A', opponent2_ms: 'A' }));
    var r = computeEnemyByGrade(ms);
    assert.deepEqual(r.map(function (b) { return b.key; }), ['inf', 'e1']);
    assert.deepEqual(r[0].enemies, [
      { ms: 'B', matches: 10, losses: 5, win_rate: 50 },
      { ms: 'A', matches: 4, losses: 3, win_rate: 25 },
      { ms: 'C', matches: 6, losses: 2, win_rate: 66.7 },
    ]);
    assert.deepEqual(r[1].enemies, [{ ms: 'A', matches: 3, losses: 0, win_rate: 100 }]);
  });
  it('負けた数が同じなら試合数の多い順(勝ち試合だけに絞ったときも名前順にならない)', function () {
    var ms = [0, 1, 2].map(function () { return withGrade(41, 41, { opponent1_ms: 'A', opponent2_ms: 'A' }); });
    for (var i = 0; i < 5; i++) ms.push(withGrade(41, 41, { opponent1_ms: 'Z', opponent2_ms: 'Z' }));
    assert.deepEqual(computeEnemyByGrade(ms)[0].enemies.map(function (e) { return e.ms; }), ['Z', 'A']);
  });
  it('階級が分からない試合だけなら空', function () {
    assert.deepEqual(computeEnemyByGrade([makeMatch({}), makeMatch({}), makeMatch({})]), []);
  });
});

describe('computePartnerCostGrade', function () {
  it('相方のコスト×相手の階級で数え、無い行・列と不明な試合を落とす', function () {
    var t = computePartnerCostGrade([
      withGrade(41, 41, { partner_cost: 2500, win: true }), withGrade(41, 41, { partner_cost: 2500, win: false }),
      withGrade(20, 20, { partner_cost: 3000, win: true }), withGrade(41, 41, { partner_cost: 0 }), makeMatch({ partner_cost: 1500 }),
    ]);
    assert.deepEqual(t.rows.map(function (r) { return r.key; }), [3000, 2500]);
    assert.deepEqual(t.cols.map(function (c) { return c.key; }), ['inf', 'low']);
    assert.deepEqual(t.cells, { 2500: { inf: { matches: 2, win_rate: 50 } }, 3000: { low: { matches: 1, win_rate: 100 } } });
    assert.equal(computePartnerCostGrade([makeMatch({})]), null);
  });
});

describe('computeBurstDeaths', function () {
  it('覚醒回数×被撃墜数。3以上はまとめ、タイムラインの無い試合は数えない', function () {
    var act = [{ type: 'ex' }];
    var t = computeBurstDeaths([
      makeMatch({ actions: act, bursts: 0, deaths: 2, win: false }), makeMatch({ actions: act, bursts: 4, deaths: 5, win: true }),
      makeMatch({ actions: act, bursts: 3, deaths: 3, win: false }), makeMatch({ actions: [], bursts: 0, deaths: 0 }), makeMatch({ actions: act, bursts: 1, deaths: null }),
    ]);
    assert.deepEqual([t.rows, t.cols].map(function (a) { return a.map(function (x) { return x.label; }); }), [['0回', '3回以上'], ['2落ち', '3落ち以上']]);
    assert.deepEqual(t.cells, { 0: { 2: { matches: 1, win_rate: 0 } }, 3: { 3: { matches: 2, win_rate: 50 } } });
  });
});

describe('computeFatigue', function () {
  function day(d, h, results) { return results.map(function (w, i) { return makeMatch({ date: d + ' ' + h + ':' + String(i * 5).padStart(2, '0'), win: w === 'W', ms: i % 2 ? 'X' : 'Y' }); }); }
  var LABELS = ['直前に負けなし', '1敗の後', '2連敗の後', '3連敗の後', '4連敗以上の後'];
  function afterLosses(ms, played) { return computeFatigue(ms, played).after_losses; }
  function rows(r) { return r.map(function (x) { return [LABELS.indexOf(x.label), x.matches, x.win_rate]; }); }
  it('連敗数ごとに次の試合の勝率を出し、4連敗以上はまとめる', function () {
    var ms = day('2026-06-01', '20', 'LLLLLWL'.split(''));
    assert.deepEqual(rows(afterLosses(ms, ms.slice().reverse())), [[0, 2, 0], [1, 1, 0], [2, 1, 0], [3, 1, 0], [4, 2, 50]]);
  });
  it('プレイ日(朝5時区切り)が変わると数え直し、深夜0時では切らない', function () {
    var ms = day('2026-06-01', '23', ['L', 'L']).concat(day('2026-06-02', '00', ['W']), day('2026-06-02', '01', ['L']), day('2026-06-02', '20', ['W']));
    assert.deepEqual(rows(afterLosses(ms, ms)), [[0, 3, 33.3], [1, 1, 0], [2, 1, 100]]);
  });
  it('その日の何戦目かと、続けて遊んだ時間で分ける(1時間より空いたら数え直す)', function () {
    var at = ['20:00', '20:30', '21:30', '22:31', '22:40', '23:31'].map(function (t, i) { return makeMatch({ date: '2026-06-01 ' + t, win: i < 3 }); });
    var r = computeFatigue(at, at);
    assert.deepEqual(r.by_nth, [{ label: '1〜5戦目', matches: 5, win_rate: 60 }, { label: '6〜10戦目', matches: 1, win_rate: 0 }]);
    // 21:30 は 20:00 から90分。22:31 は61分空いたので0分、23:31 はそこから60分
    assert.deepEqual(r.by_minutes, [{ label: '1時間未満', matches: 4, win_rate: 50 }, { label: '1時間台', matches: 2, win_rate: 50 }]);
  });
  it('連敗は絞り込む前の試合で数える', function () {
    var ms = day('2026-06-01', '20', ['L', 'L', 'W']);
    assert.deepEqual(rows(afterLosses([ms[2]], ms)), [[2, 1, 100]]);
  });
});

// --- computeTeamDeathsImpact ---

describe('computeTeamDeathsImpact', function () {
  function findGroup(result, self) {
    return result.groups.find(function (g) { return g.self === self; });
  }
  function findPartner(group, partner) {
    return group.partners.find(function (p) { return p.partner === partner; });
  }

  it('buckets by self x partner deaths and computes matches/win_rate per cell', function () {
    var matches = [
      makeMatch({ deaths: 0, partner_deaths: 0, win: true }),
      makeMatch({ deaths: 0, partner_deaths: 0, win: true }),
      makeMatch({ deaths: 0, partner_deaths: 1, win: false }),
    ];
    var result = computeTeamDeathsImpact(matches);
    var g0 = findGroup(result, 0);
    assert.ok(g0);
    var p0 = findPartner(g0, 0);
    var p1 = findPartner(g0, 1);
    assert.equal(p0.matches, 2);
    assert.equal(p0.win_rate, 100);
    assert.equal(p1.matches, 1);
    assert.equal(p1.win_rate, 0);
  });

  it('collapses deaths >= TEAM_DEATH_MAX into the "N落ち以上" bucket on both axes', function () {
    var matches = [
      makeMatch({ deaths: 3, partner_deaths: 0 }),
      makeMatch({ deaths: 5, partner_deaths: 0 }),
      makeMatch({ deaths: 0, partner_deaths: 3 }),
      makeMatch({ deaths: 0, partner_deaths: 7 }),
    ];
    var result = computeTeamDeathsImpact(matches);
    var g3 = findGroup(result, 3);
    assert.ok(g3);
    assert.equal(g3.self_label, '3落ち以上');
    assert.equal(g3.matches, 2);
    var g0 = findGroup(result, 0);
    var p3 = findPartner(g0, 3);
    assert.ok(p3);
    assert.equal(p3.partner_label, '3落ち以上');
    assert.equal(p3.matches, 2);
  });

  it('omits cells and self groups with zero matches', function () {
    var matches = [makeMatch({ deaths: 0, partner_deaths: 1 })];
    var result = computeTeamDeathsImpact(matches);
    assert.equal(result.groups.length, 1);
    assert.equal(result.groups[0].partners.length, 1);
    assert.equal(findGroup(result, 1), undefined);
  });

  it('computes self-level marginal matches and win_rate across partner cells', function () {
    var matches = [
      makeMatch({ deaths: 1, partner_deaths: 0, win: true }),
      makeMatch({ deaths: 1, partner_deaths: 0, win: true }),
      makeMatch({ deaths: 1, partner_deaths: 2, win: false }),
    ];
    var result = computeTeamDeathsImpact(matches);
    var g1 = findGroup(result, 1);
    var partnerTotal = g1.partners.reduce(function (sum, p) { return sum + p.matches; }, 0);
    assert.equal(g1.matches, partnerTotal);
    assert.equal(g1.matches, 3);
    assert.equal(g1.win_rate, Math.round(2 / 3 * 1000) / 10);
  });

  it('skips matches missing deaths or partner_deaths (type guard)', function () {
    var matches = [
      makeMatch({ deaths: 0, partner_deaths: 0 }),
      makeMatch({ deaths: 0, partner_deaths: undefined }),
      makeMatch({ deaths: undefined, partner_deaths: 0 }),
    ];
    var result = computeTeamDeathsImpact(matches);
    assert.equal(result.total, 1);
  });

  it('returns empty result for empty input', function () {
    var result = computeTeamDeathsImpact([]);
    assert.equal(result.total, 0);
    assert.deepEqual(result.groups, []);
  });

  it('sorts groups by self ascending and partners by partner ascending regardless of input order', function () {
    var matches = [
      makeMatch({ deaths: 2, partner_deaths: 1 }),
      makeMatch({ deaths: 0, partner_deaths: 2 }),
      makeMatch({ deaths: 1, partner_deaths: 0 }),
      makeMatch({ deaths: 0, partner_deaths: 0 }),
      makeMatch({ deaths: 2, partner_deaths: 0 }),
      makeMatch({ deaths: 0, partner_deaths: 1 }),
    ];
    var result = computeTeamDeathsImpact(matches);
    var selfOrder = result.groups.map(function (g) { return g.self; });
    assert.deepEqual(selfOrder, selfOrder.slice().sort(function (a, b) { return a - b; }));

    var g0 = findGroup(result, 0);
    var partnerOrder = g0.partners.map(function (p) { return p.partner; });
    assert.deepEqual(partnerOrder, [0, 1, 2]);

    var g2 = findGroup(result, 2);
    var g2PartnerOrder = g2.partners.map(function (p) { return p.partner; });
    assert.deepEqual(g2PartnerOrder, [0, 1]);
  });
});

// --- computeSeason ---

describe('computeSeason', function () {
  it('groups matches by 2-month seasons', function () {
    var matches = [
      makeMatch({ date: '2025-06-15 10:00' }),
      makeMatch({ date: '2025-06-20 10:00' }),
      makeMatch({ date: '2025-04-15 10:00' }),
    ];
    var result = computeSeason(matches);
    assert.ok(result.length >= 2);
    assert.ok(result[0].name.includes('年'));
  });

  it('includes half stats when both halves have data', function () {
    var matches = [
      makeMatch({ date: '2025-06-15 10:00' }), // 前半(6月)
      makeMatch({ date: '2025-07-15 10:00' }), // 後半(7月)
    ];
    var result = computeSeason(matches);
    var s = result.find(function (r) { return r.first_half && r.second_half; });
    assert.ok(s);
  });

  it('orders seasons chronologically, not by string sort', function () {
    var matches = [
      makeMatch({ date: '2024-10-15 10:00' }), // 10-11月
      makeMatch({ date: '2024-02-15 10:00' }), // 2-3月
      makeMatch({ date: '2024-12-15 10:00' }), // 12月-翌1月
    ];
    var names = computeSeason(matches).map(function (r) { return r.name; });
    assert.deepEqual(names, ['2024年2-3月', '2024年10-11月', '2024年12月-2025年1月']);
  });
});

// --- computeBurstCount ---

describe('computeBurstCount', function () {
  it('groups by burst count', function () {
    var matches = [
      makeMatch({ bursts: 2, actions: [{ action: 'exbst-f' }] }),
      makeMatch({ bursts: 1, actions: [{ action: 'exbst-s' }] }),
      makeMatch({ bursts: 2, actions: [{ action: 'exbst-e' }] }),
    ];
    var result = computeBurstCount(matches);
    assert.ok(result);
    assert.ok(result.by_count.length >= 2);
    var burst2 = result.by_count.find(function (b) { return b.count === 2; });
    assert.ok(burst2);
    assert.equal(burst2.matches, 2);
  });

  it('returns null for no action data', function () {
    var result = computeBurstCount([makeMatch({ actions: [] })]);
    assert.equal(result, null);
  });

  it('labels zero bursts correctly', function () {
    var matches = [makeMatch({ bursts: 0, actions: [{ action: 'ex' }] })];
    var result = computeBurstCount(matches);
    assert.ok(result);
    var zero = result.by_count.find(function (b) { return b.count === 0; });
    assert.ok(zero);
    assert.ok(zero.label.includes('未覚醒'));
  });
});

// --- computeFallOrder ---

describe('computeFallOrder', function () {
  it('classifies no-fall, first-fall, second-fall', function () {
    var matches = [
      makeMatch({
        actions: [{ action: 'death', action_start_sec: 60 }],
        partner_actions: [{ action: 'death', action_start_sec: 90 }],
      }),
      makeMatch({
        actions: [{ action: 'death', action_start_sec: 90 }],
        partner_actions: [{ action: 'death', action_start_sec: 30 }],
      }),
      makeMatch({
        actions: [{ action: 'ex', action_start_sec: 10 }],
        partner_actions: [{ action: 'death', action_start_sec: 60 }],
      }),
    ];
    var result = computeFallOrder(matches);
    assert.ok(result);
    assert.equal(result.first_fall.count, 1);
    assert.equal(result.second_fall.count, 1);
    assert.equal(result.no_fall.count, 1);
  });

  it('returns null for no action data', function () {
    var result = computeFallOrder([makeMatch({ actions: [], partner_actions: [] })]);
    assert.equal(result, null);
  });
});

// --- computeFallGap / computeScoreRank ---

describe('computeFallGap(#419)', function () {
  function deaths(secs) { return secs.map(function (t) { return { action: 'death', action_start_sec: t }; }); }
  function fall(my, partner, extra) { return makeMatch(Object.assign({ actions: deaths(my), partner_actions: deaths(partner) }, extra)); }
  function counts(ms) { return computeFallGap(ms).bands.map(function (b) { return b.matches; }); }

  it('境界ちょうどは短い側の区間に入り、小数の誤差に左右されない', function () {
    assert.deepEqual(counts([[60, 65], [60, 65.01], [60, 70], [60.23, 75.23], [60, 75.01], [60, 90], [60, 90.01]].map(function (p) { return fall([p[0]], [p[1]]); })), [1, 2, 1, 2, 1]);
  });
  it('1試合は最も近い組で1回だけ数え、勝率を区間ごとに出す', function () {
    var r = computeFallGap([fall([60, 100], [103, 200]), fall([60], [62], { win: false })]);
    assert.deepEqual([r.total, r.bands[0].matches, r.bands[0].win_rate], [2, 2, 50]);
    assert.equal(r.bands[1].win_rate, null);
  });
  it('試合を終わらせた撃墜と、片方しか落ちていない試合は数えない', function () {
    var end = { win: false, game_end_sec: 151 };
    assert.equal(computeFallGap([fall([150], [140], end), fall([60], []), fall([], [])]), null);
    assert.deepEqual(counts([fall([60, 150], [80, 145], end)]), [0, 0, 0, 1, 0]);
    assert.deepEqual(counts([fall([80, 145], [60, 150], end)]), [0, 0, 0, 1, 0], '僚機の撃墜で終わった試合');
  });
  it('15秒以内の合計は、順落ち(試合継続)の件数と一致する', function () {
    var end = { win: false, game_end_sec: 151 };
    var ms = [fall([60], [75]), fall([60], [75.01]), fall([60, 150], [65, 145], end), fall([145], [60, 150], end), fall([10], [])];
    assert.equal(counts(ms).slice(0, 3).reduce(function (a, b) { return a + b; }), computeConsecutiveFall(ms).mid_fall.count);
  });
});

describe('computeScoreRank(#395)', function () {
  it('順位ごとの試合数と勝率を自分と相方で出し、順位の無い試合は数えない', function () {
    var r = computeScoreRank([
      makeMatch({ score_ranking: 1, partner_score_ranking: 2 }),
      makeMatch({ score_ranking: 1, partner_score_ranking: 4, win: false }),
      makeMatch({ score_ranking: 0 }), makeMatch({}),
    ]);
    assert.equal(r.mine.total, 2);
    assert.deepEqual(r.mine.ranks.map(function (x) { return [x.matches, x.win_rate]; }), [[2, 50], [0, null], [0, null], [0, null]]);
    assert.deepEqual(r.partner.ranks.map(function (x) { return x.matches; }), [0, 1, 0, 1]);
  });
  it('順位が1件も無ければ null', function () { assert.equal(computeScoreRank([makeMatch({})]), null); });
});

// --- computeConsecutiveFall ---

describe('computeConsecutiveFall', function () {
  function deaths(secs) {
    return secs.map(function (t) { return { action: 'death', action_start_sec: t }; });
  }
  function fall(mySecs, partnerSecs, extra) {
    return makeMatch(Object.assign({
      actions: deaths(mySecs),
      partner_actions: deaths(partnerSecs),
    }, extra));
  }
  // 負け試合で、最後の撃墜が試合終了時刻に重なるもの
  function lost(mySecs, partnerSecs, endSec) {
    return fall(mySecs, partnerSecs, { win: false, game_end_sec: endSec });
  }

  it('counts deaths within 15s in either order, including simultaneous', function () {
    var result = computeConsecutiveFall([fall([60], [75]), fall([75], [60]), fall([60], [60])]);
    assert.equal(result.mid_fall.count, 3);
    assert.equal(result.no_fall.count, 0);
  });

  it('counts exactly 15s apart despite floating point error', function () {
    assert.equal(computeConsecutiveFall([fall([60.23], [75.23])]).mid_fall.count, 1);
  });

  it('does not count deaths more than 15s apart', function () {
    var result = computeConsecutiveFall([fall([60], [75.1]), fall([75.1], [60])]);
    assert.equal(result.mid_fall.count, 0);
    assert.equal(result.no_fall.count, 2);
  });

  it('classifies a fall ending the match as finish_fall', function () {
    var result = computeConsecutiveFall([lost([60, 150], [140], 151)]);
    assert.equal(result.finish_fall.count, 1);
    assert.equal(result.mid_fall.count, 0);
  });

  it('prefers mid_fall when a fall also happened before the finish', function () {
    var result = computeConsecutiveFall([lost([60, 150], [65, 140], 151)]);
    assert.equal(result.mid_fall.count, 1);
    assert.equal(result.finish_fall.count, 0);
  });

  it('does not treat a death as finishing in wins, time-up, or far from game end', function () {
    var result = computeConsecutiveFall([
      fall([140], [150], { win: true, game_end_sec: 151 }),
      lost([220], [228], 230),
      lost([100], [110], 151),
    ]);
    assert.equal(result.mid_fall.count, 3);
    assert.equal(result.finish_fall.count, 0);
  });

  it('treats the finishing death within 3s of game end, including simultaneous last deaths', function () {
    var result = computeConsecutiveFall([
      lost([150], [150], 151),
      lost([140], [148], 151),
      lost([140], [147.99], 151),
    ]);
    assert.equal(result.finish_fall.count, 2);
    assert.equal(result.mid_fall.count, 1);
  });

  it('classifies a lone finishing death without a pair as no_fall', function () {
    var result = computeConsecutiveFall([lost([60], [150], 151)]);
    assert.equal(result.no_fall.count, 1);
    assert.equal(result.finish_fall.count, 0);
  });

  it('includes matches where only one side died and excludes team zero-death matches', function () {
    var result = computeConsecutiveFall([fall([60], []), fall([], [60]), fall([], [])]);
    assert.equal(result.total, 2);
    assert.equal(result.no_fall.count, 2);
  });

  it('aggregates rate, win rate and dmg efficiency', function () {
    var matches = [].concat(
      makeMatches(2, function (i) { return Object.assign(fall([60], [65]), { win: i === 0 }); }),
      makeMatches(2, function () { return lost([60, 150], [140], 151); }),
      makeMatches(4, function (i) { return Object.assign(fall([60], [100]), { win: i < 3 }); })
    );
    var result = computeConsecutiveFall(matches);
    assert.equal(result.total, 8);
    assert.equal(result.mid_fall.rate, 25);
    assert.equal(result.mid_fall.win_rate, 50);
    assert.equal(result.mid_fall.dmg_efficiency, 1.25);
    assert.equal(result.finish_fall.rate, 25);
    assert.equal(result.no_fall.win_rate, 75);
  });

  it('returns null for no action data', function () {
    assert.equal(computeConsecutiveFall([makeMatch({ actions: [], partner_actions: [] })]), null);
  });
});

// --- computeBurstTiming ---

describe('computeBurstTiming', function () {
  it('classifies burst before first death as 1機目', function () {
    var matches = [
      makeMatch({
        win: true,
        actions: [
          { action: 'exbst-f', action_start_sec: 30 },
          { action: 'death', action_start_sec: 60 },
        ],
      }),
    ];
    var result = computeBurstTiming(matches);
    assert.ok(result);
    assert.equal(result.total, 1);
    var pre = result.by_timing.find(function (t) { return t.label === '1機目'; });
    assert.ok(pre);
    assert.equal(pre.count, 1);
  });

  it('classifies burst after first death as 2機目', function () {
    var matches = [
      makeMatch({
        actions: [
          { action: 'death', action_start_sec: 30 },
          { action: 'exbst-s', action_start_sec: 50 },
        ],
      }),
    ];
    var result = computeBurstTiming(matches);
    assert.ok(result);
    var post = result.by_timing.find(function (t) { return t.label === '2機目'; });
    assert.ok(post);
    assert.equal(post.count, 1);
  });

  it('handles multiple bursts across deaths in one match', function () {
    var matches = [
      makeMatch({
        actions: [
          { action: 'exbst-f', action_start_sec: 20 },
          { action: 'death', action_start_sec: 40 },
          { action: 'exbst-e', action_start_sec: 60 },
        ],
      }),
    ];
    var result = computeBurstTiming(matches);
    assert.ok(result);
    assert.equal(result.total, 1);
    var pre = result.by_timing.find(function (t) { return t.label === '1機目'; });
    var post = result.by_timing.find(function (t) { return t.label === '2機目'; });
    assert.equal(pre.count, 1);
    assert.equal(post.count, 1);
  });

  it('classifies burst after 2 deaths as 3機目', function () {
    var matches = [
      makeMatch({
        actions: [
          { action: 'death', action_start_sec: 20 },
          { action: 'death', action_start_sec: 40 },
          { action: 'exbst-f', action_start_sec: 50 },
        ],
      }),
    ];
    var result = computeBurstTiming(matches);
    assert.ok(result);
    var post2 = result.by_timing.find(function (t) { return t.label === '3機目'; });
    assert.ok(post2);
    assert.equal(post2.count, 1);
  });

  it('returns null when there are no burst events', function () {
    var matches = [makeMatch({ actions: [{ action: 'death', action_start_sec: 30 }] })];
    assert.equal(computeBurstTiming(matches), null);
  });
});

// --- computeBurstType ---

describe('computeBurstType', function () {
  it('counts F/S/E usage rate and win rate', function () {
    var matches = [
      makeMatch({ win: true, actions: [{ action: 'exbst-f', action_start_sec: 30 }] }),
      makeMatch({ win: false, actions: [{ action: 'exbst-f', action_start_sec: 30 }] }),
      makeMatch({ win: true, actions: [{ action: 'exbst-s', action_start_sec: 30 }] }),
      makeMatch({ win: true, actions: [{ action: 'exbst-e', action_start_sec: 30 }] }),
    ];
    var result = computeBurstType(matches);
    assert.ok(result);
    assert.equal(result.total_bursts, 4);
    var f = result.by_type.find(function (t) { return t.key === 'F'; });
    assert.equal(f.count, 2);
    assert.equal(f.rate, 50);
    assert.equal(f.matches, 2);
    assert.equal(f.win_rate, 50);
  });

  it('counts multiple bursts of the same type in one match once per match', function () {
    var matches = [
      makeMatch({ win: true, actions: [
        { action: 'exbst-f', action_start_sec: 20 },
        { action: 'exbst-f', action_start_sec: 60 },
      ] }),
    ];
    var result = computeBurstType(matches);
    assert.ok(result);
    var f = result.by_type.find(function (t) { return t.key === 'F'; });
    assert.equal(f.count, 2);
    assert.equal(f.matches, 1);
  });

  it('returns null when there are no burst events', function () {
    var matches = [makeMatch({ actions: [{ action: 'ex', action_start_sec: 30 }] })];
    assert.equal(computeBurstType(matches), null);
  });
});

// --- filterByMode ---

describe('filterByMode', function () {
  var matches = [makeMatch({ mode: 'shuffle' }), makeMatch({ mode: 'fixed' }), makeMatch({})];

  it('all は形式不明を含めて全件を返す', function () {
    assert.equal(filterByMode(matches, 'all').length, 3);
  });

  it('想定外の値は all と同じく全件', function () {
    assert.equal(filterByMode(matches, 'solo').length, 3);
  });

  it('shuffle / fixed はその形式の試合だけ（形式不明は除く）', function () {
    assert.deepEqual(filterByMode(matches, 'shuffle').map(function (m) { return m.mode; }), ['shuffle']);
    assert.deepEqual(filterByMode(matches, 'fixed').map(function (m) { return m.mode; }), ['fixed']);
  });
});

// --- computeFixedPartners ---

describe('computeFixedPartners', function () {
  it('タッグ登録済みの相手でもシャッフルの試合は数えない（形式不明は数える）', function () {
    var tagPartners = [{ player_name: 'パートナー', team_name: 'チームA' }];
    var matches = makeMatches(2, { partner_name: 'パートナー', mode: 'fixed' })
      .concat(makeMatches(3, { partner_name: 'パートナー', mode: 'shuffle' }))
      .concat(makeMatches(1, { partner_name: 'パートナー' }));
    var result = computeFixedPartners(matches, tagPartners);
    assert.equal(result.partners[0].matches, 3);
  });

  it('returns notice when no tag partners', function () {
    var result = computeFixedPartners([makeMatch()], []);
    assert.ok(result.notice);
    assert.deepEqual(result.partners, []);
  });

  it('returns notice when tag partners is null', function () {
    var result = computeFixedPartners([makeMatch()], null);
    assert.ok(result.notice);
  });

  it('matches tag partners by name and labels with latest player name + team name', function () {
    var tagPartners = [{ player_name: 'パートナー', team_name: 'チームA' }];
    var matches = makeMatches(5, { partner_name: 'パートナー' });
    var result = computeFixedPartners(matches, tagPartners);
    assert.equal(result.partners.length, 1);
    assert.equal(result.partners[0].partner_name, 'パートナー');
    assert.equal(result.partners[0].team_name, 'チームA');
    assert.equal(result.partners[0].matches, 5);
    assert.ok(result.partners[0].my_stats);
    assert.ok(result.partners[0].partner_stats);
  });

  it('merges partners with the same team name and shows latest name + team name', function () {
    // 同じチーム名の別プレイヤー（名前変更などで別名になったケース）を統合し、
    // 表示は最新の試合で使われていたプレイヤー名＋チーム名にする
    var tagPartners = [
      { player_name: '旧名', team_name: 'チームA' },
      { player_name: '新名', team_name: 'チームA' },
    ];
    var matches = makeMatches(3, { partner_name: '旧名', date: '2025-01-10 10:00' })
      .concat(makeMatches(4, { partner_name: '新名', date: '2025-06-20 10:00' }));
    var result = computeFixedPartners(matches, tagPartners);
    assert.equal(result.partners.length, 1);
    assert.equal(result.partners[0].partner_name, '新名');
    assert.equal(result.partners[0].team_name, 'チームA');
    assert.equal(result.partners[0].matches, 7);
  });

  it('keeps partners with empty team name separate by player name', function () {
    var tagPartners = [
      { player_name: 'ソロA', team_name: '' },
      { player_name: 'ソロB', team_name: '' },
    ];
    var matches = makeMatches(2, { partner_name: 'ソロA' })
      .concat(makeMatches(3, { partner_name: 'ソロB' }));
    var result = computeFixedPartners(matches, tagPartners);
    assert.equal(result.partners.length, 2);
    var names = result.partners.map(function (p) { return p.partner_name; }).sort();
    assert.deepEqual(names, ['ソロA', 'ソロB']);
    // チーム未統合の相方にはデフォルトのチーム名 NO_NAME_TAG が付く
    assert.ok(result.partners.every(function (p) { return p.team_name === 'NO_NAME_TAG'; }));
  });

  it('does not merge the default NO_NAME_TAG (different partners)', function () {
    // チーム名未設定はスクレイピング上デフォルトの NO_NAME_TAG になるが、実際は別々の相方
    var tagPartners = [
      { player_name: 'ソロA', team_name: 'NO_NAME_TAG' },
      { player_name: 'ソロB', team_name: 'NO_NAME_TAG' },
    ];
    var matches = makeMatches(2, { partner_name: 'ソロA' })
      .concat(makeMatches(3, { partner_name: 'ソロB' }));
    var result = computeFixedPartners(matches, tagPartners);
    assert.equal(result.partners.length, 2);
    var names = result.partners.map(function (p) { return p.partner_name; }).sort();
    assert.deepEqual(names, ['ソロA', 'ソロB']);
    // 統合はしないが、表示用にデフォルトのチーム名 NO_NAME_TAG を付ける
    assert.ok(result.partners.every(function (p) { return p.team_name === 'NO_NAME_TAG'; }));
  });

  it('returns empty partners when no matches with tag partners', function () {
    var tagPartners = [{ player_name: '誰か', team_name: 'チームX' }];
    var matches = makeMatches(5, { partner_name: '別の人' });
    var result = computeFixedPartners(matches, tagPartners);
    assert.deepEqual(result.partners, []);
  });
});

// --- burstKpi (タブ別KPI: 覚醒) ---

describe('burstKpi', function () {
  it('returns nulls for null / empty input', function () {
    var empty = { total: null, winRate2: null, matches2: null, winRate0: null, matches0: null };
    assert.deepEqual(burstKpi(null), empty);
    assert.deepEqual(burstKpi({ by_count: [] }), empty);
    assert.deepEqual(burstKpi({}), empty);
  });

  it('2覚醒以上・未覚醒の試合数と加重勝率を返す', function () {
    // count>=2: 2回(4試合,勝率50) + 3回(1試合,勝率100) → 加重勝率=(2+1)/5=60%
    var burstCount = {
      by_count: [
        { count: 0, matches: 2, win_rate: 0 },
        { count: 1, matches: 3, win_rate: 100 },
        { count: 2, matches: 4, win_rate: 50 },
        { count: 3, matches: 1, win_rate: 100 },
      ],
    };
    var r = burstKpi(burstCount);
    assert.equal(r.total, 10);
    assert.equal(r.matches2, 5);
    assert.equal(r.winRate2, 60);
    assert.equal(r.matches0, 2);
    assert.equal(r.winRate0, 0);
  });

  it('winRate は該当試合が無ければ null', function () {
    var r = burstKpi({ by_count: [{ count: 1, matches: 5, win_rate: 40 }] });
    assert.equal(r.matches2, 0);
    assert.equal(r.winRate2, null);
    assert.equal(r.matches0, 0);
    assert.equal(r.winRate0, null);
  });

  it('2覚醒以上・未覚醒の試合数を返す', function () {
    var r = burstKpi({
      by_count: [
        { count: 0, matches: 2, win_rate: 0 },
        { count: 2, matches: 4, win_rate: 50 },
        { count: 3, matches: 1, win_rate: 100 },
      ],
    });
    assert.equal(r.matches2, 5);
    assert.equal(r.matches0, 2);
    assert.equal(burstKpi({ by_count: [{ count: 1, matches: 5, win_rate: 40 }] }).matches0, 0);
  });

  it('computeBurstCount の実出力を受け取れる', function () {
    var matches = makeMatches(3, { bursts: 2, win: true, actions: [{ event: 'x' }] });
    var r = burstKpi(computeBurstCount(matches));
    assert.equal(r.matches2, 3);
    assert.equal(r.winRate2, 100);
  });
});

// --- enemyKpi (敵機相性の要約) ---

describe('enemyKpi', function () {
  it('null / 空は total 0 と worst null', function () {
    assert.deepEqual(enemyKpi(null), { total: 0, worst: null });
    assert.deepEqual(enemyKpi({ strong: [], weak: [], even: [] }), { total: 0, worst: null });
  });

  it('強・弱・互角の合計件数と最低勝率の敵機を返す', function () {
    var r = enemyKpi({
      strong: [{ ms: 'A', matches: 5, win_rate: 70 }],
      weak: [{ ms: 'B', matches: 4, win_rate: 25 }],
      even: [{ ms: 'C', matches: 6, win_rate: 50 }],
    });
    assert.equal(r.total, 3);
    assert.equal(r.worst.ms, 'B');
  });

  it('同率は試合数の多い方、それも同じなら先頭', function () {
    var r = enemyKpi({
      strong: [],
      weak: [{ ms: 'X', matches: 3, win_rate: 33.3 }, { ms: 'Y', matches: 6, win_rate: 33.3 }, { ms: 'Z', matches: 6, win_rate: 33.3 }],
      even: [],
    });
    assert.equal(r.worst.ms, 'Y');
  });
});

// --- bestWorstHour (タブ別KPI: 時間帯) ---

describe('bestWorstHour', function () {
  it('returns nulls for null / empty', function () {
    assert.deepEqual(bestWorstHour(null), { best: null, worst: null });
    assert.deepEqual(bestWorstHour({ hours: [] }), { best: null, worst: null });
  });

  it('picks max/min win_rate among hours meeting minMatches', function () {
    var tod = { hours: [
      { hour: 10, matches: 5, win_rate: 70 },
      { hour: 14, matches: 5, win_rate: 30 },
      { hour: 20, matches: 1, win_rate: 100 }, // 閾値未満で除外
    ] };
    var r = bestWorstHour(tod, 3);
    assert.equal(r.best.hour, 10);
    assert.equal(r.worst.hour, 14);
  });

  it('falls back to all hours when none meet minMatches', function () {
    var tod = { hours: [
      { hour: 9, matches: 1, win_rate: 40 },
      { hour: 21, matches: 2, win_rate: 80 },
    ] };
    var r = bestWorstHour(tod, 5);
    assert.equal(r.best.hour, 21);
    assert.equal(r.worst.hour, 9);
  });

  it('computeTimeOfDay の実出力を受け取れる', function () {
    var matches = makeMatches(5, function (i) { return { date: '2025-06-15 14:0' + i }; });
    var r = bestWorstHour(computeTimeOfDay(matches));
    assert.equal(r.best.hour, 14);
    assert.equal(r.worst.hour, 14);
  });
});

// --- partnerKpi (タブ別KPI: 相性) ---

describe('partnerKpi', function () {
  it('returns zero/nulls for null / empty', function () {
    assert.deepEqual(partnerKpi(null), { count: 0, top: null, bestWinRate: null });
    assert.deepEqual(partnerKpi([]), { count: 0, top: null, bestWinRate: null });
  });

  it('top は先頭（試合数降順前提）、bestWinRate は最高勝率', function () {
    var partner = [
      { ms: 'A', matches: 10, win_rate: 40 },
      { ms: 'B', matches: 5, win_rate: 90 },
      { ms: 'C', matches: 3, win_rate: 60 },
    ];
    var r = partnerKpi(partner);
    assert.equal(r.count, 3);
    assert.equal(r.top.ms, 'A');
    assert.equal(r.bestWinRate.ms, 'B');
  });

  it('computePartner の実出力を受け取れる', function () {
    var matches = makeMatches(4, { partner_ms: 'ザク', win: true });
    var r = partnerKpi(computePartner(matches));
    assert.equal(r.count, 1);
    assert.equal(r.top.ms, 'ザク');
    assert.equal(r.bestWinRate.ms, 'ザク');
  });
});

// --- computeBurstCross / computeBurstEndDeath ---

function burstAt(start, end) { return { action: 'exbst-f', action_start_sec: start, action_end_sec: end }; }
function deathAt(sec) { return { action: 'death', action_start_sec: sec, action_end_sec: 0 }; }

describe('computeBurstCross', function () {
  it('splits matches by whether my burst overlaps the partner burst; touching is not overlapping', function () {
    var r = computeBurstCross([
      makeMatch({ win: true, actions: [burstAt(50, 60), burstAt(120, 130)], partner_actions: [burstAt(129.99, 140)] }),
      makeMatch({ win: false, actions: [burstAt(50, 60)], partner_actions: [burstAt(60, 70)] }),
      makeMatch({ win: true, actions: [burstAt(50, 60)], partner_actions: [burstAt(100, 110)] }),
    ]);
    assert.equal(r.total, 3);
    assert.deepEqual(r.by_cross.map(function (s) { return [s.key, s.matches, s.win_rate]; }), [['crossed', 1, 100], ['apart', 2, 50]]);
  });

  it('leaves out matches where either side never burst', function () {
    assert.equal(computeBurstCross([
      makeMatch({ actions: [burstAt(50, 60)], partner_actions: [deathAt(55)] }),
      makeMatch({ actions: undefined, partner_actions: [burstAt(50, 60)] }),
    ]), null);
  });
});

describe('computeBurstEndDeath', function () {
  function keyOf(actions, end) { return computeBurstEndDeath([makeMatch({ actions: actions, game_end_sec: end })]).by_death[0].key; }

  it('counts a death after the burst ended, up to exactly 10 seconds', function () {
    assert.equal(keyOf([burstAt(50, 60.1), deathAt(60.11)]), 'after');
    assert.equal(keyOf([burstAt(50, 60.1), deathAt(70.1)]), 'after');
    assert.equal(keyOf([burstAt(50, 60.1), deathAt(70.11)]), 'none');
  });

  it('separates deaths during a burst, including the moment it ended and a second burst', function () {
    assert.equal(keyOf([burstAt(50, 60), deathAt(55)]), 'during');
    assert.equal(keyOf([burstAt(50, 60), deathAt(60)]), 'during');
    assert.equal(keyOf([burstAt(50, 60), burstAt(65, 75), deathAt(68)]), 'during');
  });

  it('does not treat a burst cut short by a death as expired', function () {
    assert.equal(keyOf([burstAt(50, 60), deathAt(60), deathAt(68)]), 'during');
  });

  it('treats the finishing death within 1 second of the truncated game end as during the burst', function () {
    assert.equal(keyOf([burstAt(135, 143), deathAt(143.4)], 143), 'during');
    assert.equal(keyOf([burstAt(135, 143), deathAt(143.4)], 150), 'after');
  });

  it('puts a match with both kinds in after', function () {
    assert.equal(keyOf([burstAt(50, 60), deathAt(65), burstAt(120, 130), deathAt(125)]), 'after');
  });

  it('reports win rate per group and ignores matches without a usable burst of mine', function () {
    var r = computeBurstEndDeath([
      makeMatch({ win: false, actions: [burstAt(50, 60), deathAt(65)] }),
      makeMatch({ win: true, actions: [burstAt(50, 60)] }),
      makeMatch({ win: true, actions: [deathAt(65)], partner_actions: [burstAt(50, 60)] }),
      makeMatch({ win: true, actions: [burstAt(50, 0)] }),
    ]);
    assert.equal(r.total, 2);
    assert.deepEqual(r.by_death.map(function (s) { return [s.key, s.matches, s.win_rate]; }), [['after', 1, 0], ['none', 1, 100]]);
    assert.equal(computeBurstEndDeath([makeMatch({ actions: undefined })]), null);
  });
});

// --- computeOverlimit ---

describe('computeOverlimit', function () {
  var standby = function (sec) { return [{ action: 'ov', action_start_sec: sec, action_end_sec: sec + 20 }]; };

  it('compares my standby with the earlier of the two enemies and ignores the partner', function () {
    var r = computeOverlimit([
      makeMatch({ win: true, actions: standby(150), opponent1_actions: standby(170), opponent2_actions: [] }),
      makeMatch({ win: false, actions: standby(150), opponent1_actions: standby(190), opponent2_actions: standby(140) }),
      makeMatch({ win: false, actions: standby(150), opponent2_actions: standby(150) }),
    ]);
    assert.equal(r.total, 3);
    assert.deepEqual(r.by_order.map(function (s) { return [s.label, s.matches, s.win_rate]; }), [
      ['相手より先', 1, 100],
      ['相手と同時', 1, 0],
      ['相手より後', 1, 0],
    ]);
  });

  it('uses the standby start, not the firing time', function () {
    var r = computeOverlimit([makeMatch({
      actions: standby(150).concat([{ action: 'exbst-ov', action_start_sec: 200 }]),
      opponent1_actions: standby(160).concat([{ action: 'exbst-ov', action_start_sec: 165 }]),
    })]);
    assert.deepEqual(r.by_order.map(function (s) { return s.key; }), ['first']);
  });

  it('leaves out matches where only one side reached standby, ignoring the partner', function () {
    var r = computeOverlimit([
      makeMatch({ actions: standby(150), opponent1_actions: standby(170) }),
      makeMatch({ actions: [{ action: 'death', action_start_sec: 60 }], opponent1_actions: standby(160) }),
      makeMatch({ actions: [], opponent1_actions: standby(160) }),
      makeMatch({ actions: standby(150), partner_actions: standby(100), opponent1_actions: [] }),
    ]);
    assert.equal(r.total, 1);
  });

  it('returns null when no match has both sides on standby', function () {
    assert.equal(computeOverlimit([makeMatch({ actions: standby(150) }), makeMatch({ actions: undefined, opponent1_actions: standby(150) })]), null);
  });
});

// --- computeGameDuration ---

describe('computeGameDuration', function () {
  it('bins by 30 seconds with boundaries at 29/30 and 229/230', function () {
    var r = computeGameDuration([
      makeMatch({ win: true, game_end_sec: 29 }),
      makeMatch({ win: false, game_end_sec: 30 }),
      makeMatch({ win: true, game_end_sec: 229 }),
      makeMatch({ win: false, game_end_sec: 230 }),
    ]);
    assert.deepEqual(r.by_duration.map(function (b) { return [b.label, b.matches, b.win_rate]; }), [
      ['0〜29秒', 1, 100],
      ['30〜59秒', 1, 0],
      ['210〜229秒', 1, 100],
      ['タイムアップ', 1, 0],
    ]);
    assert.equal(r.total, 4);
  });

  it('averages duration separately for wins and losses', function () {
    var r = computeGameDuration([
      makeMatch({ win: true, game_end_sec: 100 }),
      makeMatch({ win: true, game_end_sec: 151 }),
      makeMatch({ win: false, game_end_sec: 240 }),
    ]);
    assert.equal(r.avg_win_sec, 125.5);
    assert.equal(r.avg_lose_sec, 240);
  });

  it('leaves the loss average null when every match was won', function () {
    var r = computeGameDuration([makeMatch({ win: true, game_end_sec: 100 })]);
    assert.equal(r.avg_lose_sec, null);
  });

  it('returns null when no match has a game end time', function () {
    assert.equal(computeGameDuration([makeMatch({ game_end_sec: 0 }), makeMatch({})]), null);
  });
});

// --- アドバイス文言(#427) ---

describe('アドバイス文言', function () {
  function falls(n, my, partner, win) {
    return makeMatches(n, {
      win: win,
      actions: [{ action: 'death', action_start_sec: my }],
      partner_actions: partner == null ? [] : [{ action: 'death', action_start_sec: partner }],
    });
  }
  function noFalls(n, win) {
    return makeMatches(n, { win: win, actions: [{ action: 'ex', action_start_sec: 10 }] });
  }
  function bursted(n, type, win) {
    return makeMatches(n, { win: win, actions: [{ action: type, action_start_sec: 30 }] });
  }

  it('computeBurstCount: 2回覚醒が3試合以上で勝率が高いときだけ出る', function () {
    var two = makeMatches(3, { bursts: 2, win: true, actions: [{ action: 'ex' }] });
    var one = [makeMatch({ bursts: 1, win: false, actions: [{ action: 'ex' }] })];
    assert.deepEqual(computeBurstCount(two.concat(one)).tips, ['2回覚醒できた試合の勝率は、覚醒1回以下の試合より **100%** 高い']);
    assert.deepEqual(computeBurstCount(two.slice(1).concat(one)).tips, []);
    var oneWin = [makeMatch({ bursts: 1, win: true, actions: [{ action: 'ex' }] })];
    assert.deepEqual(computeBurstCount(two.concat(oneWin)).tips, []);
  });

  it('computeFallOrder: 先落ちと後落ちの差・先落ちの割合(60%以上)', function () {
    var result = computeFallOrder(falls(3, 30, 60, false).concat(falls(2, 60, 30, true)));
    assert.deepEqual(result.tips, [
      '**後落ち**の試合の勝率は先落ちの試合より **100%** 高い',
      '自機が撃墜された5試合のうち、先落ちは **3試合**',
    ]);
  });

  it('computeFallOrder: 差が無く先落ちが50%なら0落ちとの比較だけ出る', function () {
    var result = computeFallOrder(falls(2, 30, 60, false).concat(falls(2, 60, 30, false), noFalls(1, true)));
    assert.deepEqual(result.tips, ['0落ちの試合の勝率は先落ちの試合より **100%** 高い']);
  });

  it('computeBurstType: 5試合以上の型が2つ以上あるときだけ出る', function () {
    var f = bursted(5, 'exbst-f', true);
    assert.deepEqual(computeBurstType(f.concat(bursted(5, 'exbst-s', false))).tips,
      ['5試合以上で使った覚醒タイプのうち、勝率が最も高いのは **F覚醒**（100%）、最も低いのは **S覚醒**（0%）']);
    assert.deepEqual(computeBurstType(f.concat(bursted(4, 'exbst-s', false))).tips, []);
  });

  it('computeBurstTiming: 1機目に覚醒した試合を初覚醒が2機目以降の試合と比べる', function () {
    var pre = makeMatches(3, { win: true, actions: [{ action: 'exbst-f', action_start_sec: 20 }, { action: 'death', action_start_sec: 40 }] });
    var late = makeMatches(3, { win: false, actions: [{ action: 'death', action_start_sec: 20 }, { action: 'exbst-f', action_start_sec: 40 }] });
    assert.deepEqual(computeBurstTiming(pre.concat(late)).tips, ['1機目に覚醒できた試合の勝率は、初覚醒が2機目以降の試合より **100%** 高い']);
  });

  it('computeBurstTiming: 1機目と2機目の両方で覚醒した試合は比較相手に入れない', function () {
    var both = makeMatches(3, { win: true, actions: [
      { action: 'exbst-f', action_start_sec: 20 }, { action: 'death', action_start_sec: 40 }, { action: 'exbst-f', action_start_sec: 60 },
    ] });
    var late = makeMatches(2, { win: false, actions: [{ action: 'death', action_start_sec: 20 }, { action: 'exbst-f', action_start_sec: 40 }] });
    assert.deepEqual(computeBurstTiming(both.concat(late)).tips, []);
  });

  it('computeDailyTrend: 日別表の不調の印はアドバイスと同じ勝率40%以下', function () {
    function day(date, n, wins) {
      return makeMatches(n, function (i) { return { date: date + ' 14:' + String(10 + i), win: i < wins }; });
    }
    var result = computeDailyTrend(day('2025-06-10', 5, 2).concat(day('2025-06-11', 9, 4)));
    var marks = result.days.map(function (d) { return d.win_rate + ':' + d.mark; }).sort();
    assert.deepEqual(marks, ['40:bad', '44.4:']);
    assert.equal(result.tips.length, 1);
  });
});
