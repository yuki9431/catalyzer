import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  emptyFilters, hasActiveFilters, collectMsOptions,
  filterMatches, sortMatches, SORT_OPTIONS,
  proficiencyLabel, appliedFilterLabels, withNoteAvailability, sortDirLabel, sortLabel, activeConditions, removableFilterLabels, removeFilter, isTimedRange,
} from '../analysis/search.js';
import { computeActionPlan, evaluateGoal } from '../analysis/coach.js';
import { isPeerMatch } from '../analysis/stats.js';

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
    score: 500,
    bursts: 2,
    actions: [],
    partner_actions: [],
    partner_ms: 'ザク',
    partner_cost: 2000,
    partner_name: 'パートナー',
    opponent1_ms: 'シャアザク',
    opponent2_ms: 'ゲルググ',
  }, overrides);
}

describe('emptyFilters / hasActiveFilters', function () {
  it('empty filters are not active', function () {
    assert.equal(hasActiveFilters(emptyFilters()), false);
  });
  it('detects a set result filter', function () {
    var f = emptyFilters();
    f.result = 'win';
    assert.equal(hasActiveFilters(f), true);
  });
  it('detects a set text/number filter', function () {
    var f = emptyFilters();
    f.myMsList = ['ガンダム'];
    assert.equal(hasActiveFilters(f), true);
    var g = emptyFilters();
    g.dmgGivenMin = 500;
    assert.equal(hasActiveFilters(g), true);
  });
});

describe('collectMsOptions', function () {
  it('tallies mine/partners/enemies by frequency', function () {
    var matches = [
      makeMatch({ ms: 'A', partner_ms: 'P1', opponent1_ms: 'E1', opponent2_ms: 'E2' }),
      makeMatch({ ms: 'A', partner_ms: 'P2', opponent1_ms: 'E1', opponent2_ms: 'E3' }),
      makeMatch({ ms: 'B', partner_ms: 'P1', opponent1_ms: 'E1', opponent2_ms: '' }),
    ];
    var opts = collectMsOptions(matches);
    assert.equal(opts.mine[0].name, 'A');
    assert.equal(opts.mine[0].matches, 2);
    // E1 appears in all 3 matches → most frequent enemy
    assert.equal(opts.enemies[0].name, 'E1');
    assert.equal(opts.enemies[0].matches, 3);
    // empty opponent2 in third match is ignored
    var names = opts.enemies.map(function (e) { return e.name; });
    assert.equal(names.indexOf(''), -1);
  });
  it('counts a mirror matchup (same ms on both opponents) once per match', function () {
    var matches = [
      makeMatch({ opponent1_ms: 'ザクII', opponent2_ms: 'ザクII' }),
      makeMatch({ opponent1_ms: 'ザクII', opponent2_ms: 'グフ' }),
    ];
    var opts = collectMsOptions(matches);
    var zaku = opts.enemies.find(function (e) { return e.name === 'ザクII'; });
    // 1試合目で2回出現するが、試合数としては2（各試合1回）
    assert.equal(zaku.matches, 2);
  });
  it('handles empty input', function () {
    var opts = collectMsOptions([]);
    assert.deepEqual(opts, { proficiencies: [], partnerProficiencies: [], mine: [], partners: [], enemies: [], myTags: [], enemyCostPairs: [], playerNames: [], enemyTags: [] });
  });
  it('orders enemyCostPairs by cost descending (not by match count)', function () {
    var matches = [
      makeMatch({ opponent1_cost: 2000, opponent2_cost: 2000 }),
      makeMatch({ opponent1_cost: 2000, opponent2_cost: 2000 }),
      makeMatch({ opponent1_cost: 3000, opponent2_cost: 2500 }),
    ];
    var opts = collectMsOptions(matches);
    // 対戦数は 2000+2000 の方が多いが、コスト降順で 3000+2500 が先
    assert.equal(opts.enemyCostPairs[0].name, '3000 + 2500');
    assert.equal(opts.enemyCostPairs[1].name, '2000 + 2000');
  });
  it('tallies own team (myTags) from team_name only', function () {
    var matches = [
      makeMatch({ team_name: 'アルファ', opponent_team_name: 'ブラボー' }),
      makeMatch({ team_name: 'アルファ', opponent_team_name: 'チャーリー' }),
      makeMatch({ team_name: '', opponent_team_name: '' }),
    ];
    var opts = collectMsOptions(matches);
    // 自陣アルファが2試合で最頻。敵陣タッグ(ブラボー等)は myTags に含まない
    assert.equal(opts.myTags[0].name, 'アルファ');
    assert.equal(opts.myTags[0].matches, 2);
    var names = opts.myTags.map(function (t) { return t.name; });
    assert.equal(names.indexOf('ブラボー'), -1);
    assert.equal(names.indexOf(''), -1);
  });
});

describe('filterMatches', function () {
  var matches = [
    makeMatch({ date: '2025-06-10 10:00', ms: 'ガンダム', win: true, dmg_given: 1200, dmg_taken: 600, kills: 3, deaths: 0, partner_ms: 'ザク', opponent1_ms: 'X', opponent2_ms: 'Y' }),
    makeMatch({ date: '2025-06-15 12:00', ms: 'ズゴック', win: false, dmg_given: 700, dmg_taken: 1100, kills: 1, deaths: 2, partner_ms: 'グフ', opponent1_ms: 'Y', opponent2_ms: 'Z' }),
    makeMatch({ date: '2025-06-20 20:00', ms: 'ガンダム', win: true, dmg_given: 900, dmg_taken: 900, kills: 2, deaths: 1, partner_ms: 'ザク', opponent1_ms: 'Z', opponent2_ms: 'X' }),
  ];

  it('returns all with empty filters', function () {
    assert.equal(filterMatches(matches, emptyFilters()).length, 3);
  });
  it('レポートの時刻つき日付指定(rangeStart/rangeEnd)は時刻まで絞る', function () {
    var f = emptyFilters(); f.dateFrom = '2025-06-15'; f.dateTo = '2025-06-20'; f.rangeStart = '2025-06-15 12:30'; f.rangeEnd = '2025-06-20 23:59';
    assert.deepEqual(filterMatches(matches, f).map(function (m) { return m.date; }), ['2025-06-20 20:00']);
  });
  it('filters by date range (inclusive, date-only)', function () {
    var f = emptyFilters(); f.dateFrom = '2025-06-15'; f.dateTo = '2025-06-20';
    var r = filterMatches(matches, f);
    assert.equal(r.length, 2);
    assert.equal(r[0].date, '2025-06-15 12:00');
  });
  it('filters by my ms', function () {
    var f = emptyFilters(); f.myMsList = ['ガンダム'];
    assert.equal(filterMatches(matches, f).length, 2);
  });
  it('filters by partner ms', function () {
    var f = emptyFilters(); f.partnerMsList = ['グフ'];
    assert.equal(filterMatches(matches, f).length, 1);
  });
  it('filters by enemy ms multi-select (OR: any selected among opponents)', function () {
    var f = emptyFilters(); f.enemyMsList = ['Y']; f.enemyMsMode = 'or';
    assert.equal(filterMatches(matches, f).length, 2);
    // Y または Z のどちらかが相手にいる試合（全3件）
    var f2 = emptyFilters(); f2.enemyMsList = ['Y', 'Z']; f2.enemyMsMode = 'or';
    assert.equal(filterMatches(matches, f2).length, 3);
  });
  it('filters by enemy ms multi-select (AND: enemy composition, all present)', function () {
    var ms = [
      makeMatch({ opponent1_ms: 'ターンX', opponent2_ms: 'アリュゼウス' }),
      makeMatch({ opponent1_ms: 'アリュゼウス', opponent2_ms: 'ターンX' }), // 順不同で同編成
      makeMatch({ opponent1_ms: 'ターンX', opponent2_ms: 'ザク' }),
    ];
    var f = emptyFilters(); f.enemyMsList = ['ターンX', 'アリュゼウス']; f.enemyMsMode = 'and';
    // 両方そろっている試合のみ（順不同OK）＝2件
    assert.equal(filterMatches(ms, f).length, 2);
  });
  it('filters by player name scope (ally / enemy / both)', function () {
    var ms = [
      makeMatch({ partner_name: 'シャア', opponent1_name: '敵A', opponent2_name: '敵B' }),
      makeMatch({ partner_name: '相方X', opponent1_name: 'シャア', opponent2_name: '敵C' }),
    ];
    // both: 相方でも相手でもヒット → 2件
    var both = emptyFilters(); both.playerName = 'シャア';
    assert.equal(filterMatches(ms, both).length, 2);
    // ally: 相方名のみ → 1件目
    var ally = emptyFilters(); ally.playerName = 'シャア'; ally.playerNameScope = 'ally';
    assert.equal(filterMatches(ms, ally).length, 1);
    assert.equal(filterMatches(ms, ally)[0].partner_name, 'シャア');
    // enemy: 相手名のみ → 2件目
    var enemy = emptyFilters(); enemy.playerName = 'シャア'; enemy.playerNameScope = 'enemy';
    assert.equal(filterMatches(ms, enemy).length, 1);
    assert.equal(filterMatches(ms, enemy)[0].opponent1_name, 'シャア');
  });
  it('filters by player name (partner or enemy, partial, case-insensitive)', function () {
    var ms = [
      makeMatch({ partner_name: 'ガンダムマスター', opponent1_name: '敵A', opponent2_name: '敵B' }),
      makeMatch({ partner_name: 'Red Comet', opponent1_name: 'シャア', opponent2_name: 'ララァ' }),
      makeMatch({ partner_name: 'しゃあ専用', opponent1_name: 'アムロ', opponent2_name: 'ブライト' }),
    ];
    // 相方名にヒット
    var partial = emptyFilters(); partial.playerName = 'マスター';
    assert.equal(filterMatches(ms, partial).length, 1);
    // 大小文字無視（相方名）
    var ci = emptyFilters(); ci.playerName = 'red';
    assert.equal(filterMatches(ms, ci).length, 1);
    // 前後空白は無視
    var trimmed = emptyFilters(); trimmed.playerName = '  Comet  ';
    assert.equal(filterMatches(ms, trimmed).length, 1);
    // 敵1の名前にヒット
    var enemy1 = emptyFilters(); enemy1.playerName = 'アムロ';
    assert.equal(filterMatches(ms, enemy1).length, 1);
    // 敵2の名前にヒット
    var enemy2 = emptyFilters(); enemy2.playerName = 'ブライト';
    assert.equal(filterMatches(ms, enemy2).length, 1);
    // 全角英字でも半角の名前に当たる
    var wide = emptyFilters(); wide.playerName = 'ＲＥＤ　ｃｏｍｅｔ';
    assert.equal(filterMatches(ms, wide).length, 1);
    // ひらがなでもカタカナの名前に当たる
    var kana = emptyFilters(); kana.playerName = 'しゃあ';
    assert.equal(filterMatches(ms, kana).length, 2);
    // カタカナでもひらがなの名前に当たる
    var kata = emptyFilters(); kata.playerName = 'シャア専用';
    assert.equal(filterMatches(ms, kata).length, 1);
    // どこにも無ければ0件
    var none = emptyFilters(); none.playerName = '存在しない';
    assert.equal(filterMatches(ms, none).length, 0);
  });
  it('player name filter treats missing names safely', function () {
    var ms = [makeMatch({ partner_name: undefined, opponent1_name: undefined, opponent2_name: undefined })];
    var f = emptyFilters(); f.playerName = 'a';
    assert.equal(filterMatches(ms, f).length, 0);
  });
  it('filters by own tag (myTagName, exact match on team_name)', function () {
    var ms = [
      makeMatch({ team_name: 'アルファ', opponent_team_name: 'ブラボー' }),
      makeMatch({ team_name: 'アルファ', opponent_team_name: 'チャーリー' }),
      makeMatch({ team_name: 'デルタ', opponent_team_name: 'アルファ' }),
    ];
    // 自陣team_nameのみ完全一致（敵陣にアルファがある3件目はヒットしない）
    var own = emptyFilters(); own.myTagList = ['アルファ'];
    assert.equal(filterMatches(ms, own).length, 2);
    // 完全一致（部分文字列では一致しない）
    var partial = emptyFilters(); partial.myTagList = ['アル'];
    assert.equal(filterMatches(ms, partial).length, 0);
  });
  it('filters by enemy tag (enemyTagName, partial match on opponent_team_name)', function () {
    var ms = [
      makeMatch({ team_name: 'アルファ', opponent_team_name: 'ブラボー団' }),
      makeMatch({ team_name: 'チャーリー', opponent_team_name: 'デルタ' }),
    ];
    // 敵陣タッグの部分一致
    var partial = emptyFilters(); partial.enemyTagName = 'ブラボー';
    assert.equal(filterMatches(ms, partial).length, 1);
    // 大小文字無視 + 前後空白無視
    var ci = emptyFilters(); ci.enemyTagName = '  デルタ ';
    assert.equal(filterMatches(ms, ci).length, 1);
    // 全角半角を区別しない（半角の入力で全角のタッグ名に当たる）
    var wideTag = [makeMatch({ opponent_team_name: 'ＴＥＡＭ　Ａ' }), makeMatch({ opponent_team_name: 'ＴＥＡＭ　Ｂ' })];
    var narrow = emptyFilters(); narrow.enemyTagName = 'team a';
    assert.equal(filterMatches(wideTag, narrow).length, 1);
    // 自陣team_nameは敵タッグ検索の対象外
    var ownOnly = emptyFilters(); ownOnly.enemyTagName = 'アルファ';
    assert.equal(filterMatches(ms, ownOnly).length, 0);
    // 空タッグ名(シャッフル)は安全にスキップ
    var missing = [makeMatch({ opponent_team_name: '' })];
    var f = emptyFilters(); f.enemyTagName = 'ブラボー';
    assert.equal(filterMatches(missing, f).length, 0);
  });
  it('filters by my cost (exact, numeric)', function () {
    var ms = [
      makeMatch({ ms_cost: 3000 }), makeMatch({ ms_cost: 2500 }), makeMatch({ ms_cost: 3000 }),
    ];
    var f = emptyFilters(); f.myCostList = ['3000'];
    assert.equal(filterMatches(ms, f).length, 2);
    var f2 = emptyFilters(); f2.myCostList = ['1500'];
    assert.equal(filterMatches(ms, f2).length, 0);
  });
  it('filters by partner cost (exact, numeric)', function () {
    var ms = [
      makeMatch({ partner_cost: 2000 }), makeMatch({ partner_cost: 1500 }),
    ];
    var f = emptyFilters(); f.partnerCostList = ['2000'];
    assert.equal(filterMatches(ms, f).length, 1);
  });
  it('filters by enemy cost pair (order-independent, normalized)', function () {
    var ms = [
      makeMatch({ opponent1_cost: 3000, opponent2_cost: 2500 }),
      makeMatch({ opponent1_cost: 2500, opponent2_cost: 3000 }), // 同編成(順不同)
      makeMatch({ opponent1_cost: 2000, opponent2_cost: 2000 }),
    ];
    var f = emptyFilters(); f.enemyCostPairList = ['3000 + 2500'];
    assert.equal(filterMatches(ms, f).length, 2);
    var f2 = emptyFilters(); f2.enemyCostPairList = ['2000 + 2000'];
    assert.equal(filterMatches(ms, f2).length, 1);
    // 未取得(0)コストは対象外
    var miss = [makeMatch({ opponent1_cost: 0, opponent2_cost: 3000 })];
    var f3 = emptyFilters(); f3.enemyCostPairList = ['3000 + 2500'];
    assert.equal(filterMatches(miss, f3).length, 0);
  });
  it('filters by score / ex_dmg / bursts ranges', function () {
    var ms = [
      makeMatch({ score: 300, ex_dmg: 100, bursts: 1 }),
      makeMatch({ score: 600, ex_dmg: 250, bursts: 3 }),
    ];
    var sc = emptyFilters(); sc.scoreMin = 500;
    assert.equal(filterMatches(ms, sc).length, 1);
    var ex = emptyFilters(); ex.exDmgMax = 150;
    assert.equal(filterMatches(ms, ex).length, 1);
    var bu = emptyFilters(); bu.burstsMin = 2; bu.burstsMax = 4;
    assert.equal(filterMatches(ms, bu).length, 1);
  });
  it('filters by result', function () {
    var win = emptyFilters(); win.result = 'win';
    assert.equal(filterMatches(matches, win).length, 2);
    var loss = emptyFilters(); loss.result = 'loss';
    assert.equal(filterMatches(matches, loss).length, 1);
  });
  it('filters by damage range', function () {
    var f = emptyFilters(); f.dmgGivenMin = 800; f.dmgGivenMax = 1000;
    var r = filterMatches(matches, f);
    assert.equal(r.length, 1);
    assert.equal(r[0].dmg_given, 900);
  });
  it('filters by kills/deaths range', function () {
    var f = emptyFilters(); f.deathsMax = 0;
    var r = filterMatches(matches, f);
    assert.equal(r.length, 1);
    assert.equal(r[0].deaths, 0);
  });
  it('combines multiple conditions (AND)', function () {
    var f = emptyFilters();
    f.myMsList = ['ガンダム']; f.result = 'win'; f.dmgGivenMin = 1000;
    var r = filterMatches(matches, f);
    assert.equal(r.length, 1);
    assert.equal(r[0].dmg_given, 1200);
  });
  it('does not mutate the input array', function () {
    var copy = matches.slice();
    filterMatches(matches, { myMs: 'ガンダム' });
    assert.deepEqual(matches, copy);
  });
});

describe('sortMatches', function () {
  var matches = [
    makeMatch({ date: '2025-06-10 10:00', dmg_given: 1200, kills: 3 }),
    makeMatch({ date: '2025-06-20 20:00', dmg_given: 700, kills: 1 }),
    makeMatch({ date: '2025-06-15 12:00', dmg_given: 900, kills: 3 }),
  ];

  it('sorts by date descending', function () {
    var r = sortMatches(matches, 'date', true);
    assert.deepEqual(r.map(function (m) { return m.date; }),
      ['2025-06-20 20:00', '2025-06-15 12:00', '2025-06-10 10:00']);
  });
  it('sorts by date ascending', function () {
    var r = sortMatches(matches, 'date', false);
    assert.equal(r[0].date, '2025-06-10 10:00');
  });
  it('sorts by numeric field descending', function () {
    var r = sortMatches(matches, 'dmg_given', true);
    assert.deepEqual(r.map(function (m) { return m.dmg_given; }), [1200, 900, 700]);
  });
  it('breaks ties by most recent date', function () {
    var r = sortMatches(matches, 'kills', true);
    // two matches have kills=3; the newer (06-15) comes before the older (06-10)
    assert.equal(r[0].kills, 3);
    assert.equal(r[0].date, '2025-06-15 12:00');
    assert.equal(r[1].date, '2025-06-10 10:00');
  });
  it('does not mutate the input array', function () {
    var copy = matches.slice();
    sortMatches(matches, 'dmg_given', true);
    assert.deepEqual(matches, copy);
  });
});

describe('SORT_OPTIONS', function () {
  it('every option has key and label', function () {
    SORT_OPTIONS.forEach(function (o) {
      assert.ok(o.key && o.label);
    });
  });
});

describe('appliedFilterLabels', function () {
  it('returns [] for empty filters', function () {
    assert.deepEqual(appliedFilterLabels(emptyFilters()), []);
    assert.deepEqual(appliedFilterLabels(null), []);
  });
  it('lists basic six items in order with wording', function () {
    var f = emptyFilters();
    f.result = 'win'; f.playDays = '30d'; f.myMsList = ['A', 'B', 'C']; f.partnerMsList = ['P'];
    f.playerName = ' abc '; f.dateFrom = '2025-06-01';
    assert.deepEqual(appliedFilterLabels(f), [
      '期間: 直近30日', '自機: A ほか2', '僚機: P', 'プレイヤー名: abc', '勝敗: 勝利', '日付: 2025-06-01以降',
    ]);
  });
  it('時刻を指定した日付指定は時刻まで出し、終日なら日単位のまま', function () {
    var f = emptyFilters(); f.dateFrom = '2025-06-01'; f.dateTo = '2025-06-02';
    f.rangeStart = '2025-06-01 18:00'; f.rangeEnd = '2025-06-02 23:59';
    assert.deepEqual(appliedFilterLabels(f), ['日付: 2025-06-01 18:00〜2025-06-02 23:59']);
    f.rangeStart = '2025-06-01 00:00';
    assert.deepEqual(appliedFilterLabels(f), ['日付: 2025-06-01〜2025-06-02']);
    assert.equal(isTimedRange(f), false);
    f.rangeEnd = '2025-06-02 22:00';
    assert.equal(isTimedRange(f), true);
  });
  it('shows enemy mode only for 2+ enemies', function () {
    var f = emptyFilters();
    f.enemyMsList = ['X'];
    assert.deepEqual(appliedFilterLabels(f), ['敵機: X']);
    f.enemyMsList = ['X', 'Y']; f.enemyMsMode = 'and';
    assert.deepEqual(appliedFilterLabels(f), ['敵機（すべて含む）: X ほか1']);
    f.enemyMsMode = 'or';
    assert.deepEqual(appliedFilterLabels(f), ['敵機（どれかを含む）: X ほか1']);
  });
  it('handles name scope and loss', function () {
    var f = emptyFilters();
    f.playerName = 'n'; f.playerNameScope = 'ally'; f.result = 'loss';
    assert.deepEqual(appliedFilterLabels(f), ['プレイヤー名（相方）: n', '勝敗: 敗北']);
    f.playerNameScope = 'enemy';
    assert.equal(appliedFilterLabels(f)[0], 'プレイヤー名（相手）: n');
    f.playerNameScope = 'both';
    assert.equal(appliedFilterLabels(f)[0], 'プレイヤー名: n');
  });
  it('orders detail conditions', function () {
    var f = emptyFilters();
    f.enemyCostPairList = ['3000 + 3000', '3000 + 2500']; f.partnerCostList = [2000]; f.myCostList = [3000];
    f.enemyTagName = ' タグ '; f.myTagList = ['T1'];
    assert.deepEqual(appliedFilterLabels(f), [
      '味方タッグ: T1', '相手タッグ: タグ', '自機コスト: 3000', '僚機コスト: 2000', '相手コスト編成: 3000 + 3000 ほか1',
    ]);
  });
  it('formats date until', function () {
    var f = emptyFilters(); f.dateTo = '2025-06-30';
    assert.deepEqual(appliedFilterLabels(f), ['日付: 2025-06-30以前']);
    f.dateFrom = '2025-06-01';
    assert.deepEqual(appliedFilterLabels(f), ['日付: 2025-06-01〜2025-06-30']);
  });
  it('formats ranges incl. zero and fixed order', function () {
    var f = emptyFilters();
    f.burstsMin = '1'; f.exDmgMax = '0'; f.scoreMin = 100; f.scoreMax = 200;
    f.deathsMax = 3; f.killsMin = '2'; f.dmgTakenMin = 500; f.dmgTakenMax = 800; f.dmgGivenMin = 0;
    assert.deepEqual(appliedFilterLabels(f), [
      '与ダメージ: 0以上', '被ダメージ: 500〜800', '撃墜数: 2以上', '被撃墜数: 3以下',
      'スコア: 100〜200', 'EXダメージ: 0以下', '覚醒回数: 1以上',
    ]);
  });
  it('ignores blank name, non-numeric range and unknown period', function () {
    var f = emptyFilters();
    f.playerName = '   '; f.dmgGivenMin = 'abc'; f.playDays = 'valueOf';
    assert.deepEqual(appliedFilterLabels(f), []);
    assert.equal(hasActiveFilters(f), true);
  });
});

describe('sortDirLabel / sortLabel', function () {
  it('switches wording by key', function () {
    assert.equal(sortDirLabel('date', true), '新しい順');
    assert.equal(sortDirLabel('date', false), '古い順');
    assert.equal(sortDirLabel('kills', true), '大きい順');
    assert.equal(sortDirLabel('kills', false), '小さい順');
  });
  it('builds trigger label and falls back to date', function () {
    assert.equal(sortLabel('dmg_given', true), '与ダメージが大きい順');
    assert.equal(sortLabel('date', false), '日付が古い順');
    assert.equal(sortLabel('nope', true), '日付が新しい順');
  });
});

function death(t) { return { action: 'death', action_start_sec: t, action_end_sec: 0 }; }
function burst(a, b) { return { action: 'exbst-f', action_start_sec: a, action_end_sec: b }; }
function dateAt(i) { return '2025-06-' + String(1 + Math.floor(i / 5)).padStart(2, '0') + ' 20:0' + (i % 5); }

// 負け試合は覚醒前に先落ち・順落ち、勝ち試合は覚醒を先に使う二極のデータ
function polar(n) {
  var out = [];
  for (var i = 0; i < n; i++) {
    var win = i % 3 === 0;
    out.push(makeMatch(win ? {
      date: dateAt(i), win: true, ms: i % 2 ? 'ザク' : 'ガンダム', deaths: 1, dmg_given: 1500 + i, dmg_taken: 500 + i, ex_dmg: 400, bursts: 2,
      actions: [burst(10, 20), burst(60, 70), death(90)], partner_actions: [death(50)],
    } : {
      date: dateAt(i), win: false, ms: i % 2 ? 'ザク' : 'ガンダム', deaths: 3, dmg_given: 600 + i, dmg_taken: 1500 + i, ex_dmg: i % 2 ? 100 : 0, bursts: i % 2,
      actions: i % 2 ? [burst(40, 50), death(20), death(45), death(120)] : [death(20 + (i % 5)), death(100)], partner_actions: [death(30 + (i % 5))],
    }));
  }
  return out;
}

describe('loss pattern filters', function () {
  it('has empty defaults and counts a pattern as an active filter', function () {
    var f = emptyFilters();
    assert.deepEqual(f.patterns, []);
    assert.equal(f.patternMode, 'and');
    assert.equal(f.goal, null);
    assert.equal(f.focusRange, null);
    assert.equal(hasActiveFilters(f), false);
    f.patterns = ['burst'];
    assert.equal(hasActiveFilters(f), true);
    f = emptyFilters(); f.goal = { key: 'dmg_given', line: 1000 };
    assert.equal(hasActiveFilters(f), true);
    f = emptyFilters(); f.focusRange = { after: '2025-06-01 00:00', until: '' };
    assert.equal(hasActiveFilters(f), true);
  });

  it('ignores invalid pattern / goal / range values', function () {
    var f = emptyFilters();
    f.patterns = ['deaths']; f.goal = { key: 'no_such_pattern' }; f.focusRange = { after: '', until: '' };
    assert.deepEqual(activeConditions(f), []);
    assert.equal(hasActiveFilters(f), false);
    f.patterns = ['valueOf', 1, null];
    assert.deepEqual(activeConditions(f), []);
    f.patterns = 'burst';
    assert.deepEqual(activeConditions(f), []);
    assert.equal(filterMatches(polar(10), f).length, 10);
  });

  it('filters by sheet pattern (null = undecidable is excluded)', function () {
    var ms = polar(20).concat([makeMatch({ date: '2025-07-01 10:00', actions: [], partner_actions: [] })]);
    var f = emptyFilters(); f.patterns = ['burst'];
    var got = filterMatches(ms, f);
    assert.ok(got.length > 0 && got.every(function (m) { return !m.win; }));
  });

  it('ANDs goal and pattern', function () {
    var noFall = makeMatch({ date: '2025-07-02 10:00', dmg_given: 500, actions: [], partner_actions: [{ action: 'death', action_start_sec: 30, action_end_sec: 0 }] });
    var ms = polar(20).concat([noFall]);
    var f = emptyFilters(); f.goal = { key: 'dmg_given', line: 1000 };
    var a = filterMatches(ms, f).length;
    f.patterns = ['fall_first'];
    var b = filterMatches(ms, f).length;
    assert.ok(b > 0);
    assert.equal(b, a - 1);
  });

  it('does not repeat a condition chosen both from home and the sheet', function () {
    var f = emptyFilters(); f.goal = { key: 'burst' }; f.patterns = ['burst', 'burst'];
    assert.deepEqual(activeConditions(f), [{ key: 'burst' }]);
    assert.equal(appliedFilterLabels(f).length, 0);
    assert.equal(removableFilterLabels(f).length, 1);
  });

  it('applies focusRange as (after, until]', function () {
    var ms = polar(10);
    var f = emptyFilters(); f.focusRange = { after: ms[2].date, until: ms[5].date };
    assert.deepEqual(filterMatches(ms, f).map(function (m) { return m.date; }), [ms[3].date, ms[4].date, ms[5].date]);
    f.focusRange = { after: ms[7].date, until: '' };
    assert.equal(filterMatches(ms, f).length, 2);
  });

  it('removes focusRange together with goal, but keeps goal when only the range is removed', function () {
    var f = emptyFilters();
    f.goal = { key: 'burst' };
    f.focusRange = { after: '2025-06-01 00:00', until: '' };
    var g = removeFilter(f, 'goal');
    assert.equal(g.goal, null);
    assert.equal(g.focusRange, null);
    var r = removeFilter(f, 'focusRange');
    assert.deepEqual(r.goal, { key: 'burst' });
    assert.equal(r.focusRange, null);
    assert.deepEqual(f.focusRange, { after: '2025-06-01 00:00', until: '' });
  });

  it('builds labels', function () {
    var f = emptyFilters();
    f.patterns = ['burst'];
    f.goal = { key: 'dmg_given', line: 1500 };
    f.focusRange = { after: '2025-06-01 00:00', until: '' };
    assert.deepEqual(appliedFilterLabels(f), ['試合の展開: 1機目で覚醒せず落ちた']);
    assert.deepEqual(removableFilterLabels(f), [
      { field: 'goal', label: '負け筋: 与ダメ1500未満' },
      { field: 'focusRange', label: '挑戦中のミッションの試合' },
    ]);
    assert.deepEqual(activeConditions(f), [{ key: 'dmg_given', line: 1500 }, { key: 'burst' }]);
  });

  it('combines several patterns with AND or OR', function () {
    function death(t) { return { action: 'death', action_start_sec: t, action_end_sec: 0 }; }
    function burstAct(s, e) { return { action: 'exbst-f', action_start_sec: s, action_end_sec: e }; }
    // a: 先落ち・1機目覚醒なし / b: 先落ちだが先に覚醒 / c: 後落ち・1機目覚醒なし / d: 落ちていない
    var a = makeMatch({ date: '2025-07-01 10:00', actions: [death(30)], partner_actions: [death(60)] });
    var b = makeMatch({ date: '2025-07-01 10:05', actions: [burstAct(10, 20), death(30)], partner_actions: [death(60)] });
    var c = makeMatch({ date: '2025-07-01 10:10', actions: [death(70)], partner_actions: [death(60)] });
    var d = makeMatch({ date: '2025-07-01 10:15', actions: [burstAct(10, 20)], partner_actions: [death(60)] });
    var ms = [a, b, c, d];
    var f = emptyFilters(); f.patterns = ['fall_first', 'burst'];
    assert.deepEqual(filterMatches(ms, f), [a]);
    f.patternMode = 'or';
    assert.deepEqual(filterMatches(ms, f), [a, b, c]);
    // goal は展開の絞り方にかかわらず必ず当てはまる
    f.goal = { key: 'fall_order', avoid: 'second' };
    assert.deepEqual(filterMatches(ms, f), [c]);
  });

  it('labels several patterns with the mode', function () {
    var f = emptyFilters(); f.patterns = ['burst', 'fall_first'];
    assert.deepEqual(appliedFilterLabels(f), ['試合の展開（すべて当てはまる）: 1機目で覚醒せず落ちた ほか1']);
    f.patternMode = 'or';
    assert.deepEqual(appliedFilterLabels(f), ['試合の展開（どれかに当てはまる）: 1機目で覚醒せず落ちた ほか1']);
    f.patterns = ['fall_first'];
    assert.deepEqual(appliedFilterLabels(f), ['試合の展開: 先落ちした']);
  });

  it('matches the mission count for every mission, also within a single MS', function () {
    [null, 'ガンダム'].forEach(function (ms) {
      var all = polar(40);
      var plan = computeActionPlan(all.filter(function (m) { return !ms || m.ms === ms; }));
      assert.ok(plan.actions.length > 0);
      plan.actions.forEach(function (a) {
        var f = emptyFilters(); f.goal = a.goal; if (ms) f.myMsList = [ms];
        assert.equal(filterMatches(all, f).length, a.unachieved, a.key);
      });
    });
  });

  it('同階級以上のミッションの件数と、同階級以上で絞った一覧の件数が合う', function () {
    var all = polar(80).map(function (m, i) { return Object.assign({}, m, i % 5 === 4 ? {} : { grade: 35, opponent1_grade: 35, opponent2_grade: i % 5 < 2 ? 34 : 36 }); });
    var peers = all.filter(function (m) { return isPeerMatch(m) === true; });
    var plan = computeActionPlan(peers);
    assert.ok(peers.length > 0 && peers.length < all.length && plan.actions.length > 0);
    plan.actions.forEach(function (a) {
      var f = emptyFilters(); f.goal = a.goal; f.peerOnly = true;
      assert.equal(filterMatches(all, f).length, a.unachieved, a.key);
    });
  });

  it('同階級以上の条件は×で外せて、それだけでも絞り込み中になる', function () {
    var f = emptyFilters(); f.peerOnly = true;
    assert.equal(hasActiveFilters(f), true);
    assert.deepEqual(removableFilterLabels(f), [{ field: 'peerOnly', label: '同階級以上の試合だけ' }]);
    assert.equal(hasActiveFilters(removeFilter(f, 'peerOnly')), false);
    f.focusRange = { after: '2026-01-01 00:00', until: '' };
    assert.equal(removeFilter(f, 'peerOnly').focusRange, null);
  });

  it('matches the X marks of a challenge with 10+ and fewer than 10 judged matches', function () {
    var all = polar(40);
    [{ since: dateAt(4), goal: { key: 'dmg_given', line: 1000 } }, { since: dateAt(30), goal: { key: 'burst' } }].forEach(function (c) {
      var targets = all.filter(function (m) { return m.date > c.since; });
      var ev = evaluateGoal(c.goal, targets, 10);
      var missed = ev.marks.filter(function (x) { return !x.ok; }).length;
      var f = emptyFilters(); f.goal = c.goal;
      f.focusRange = { after: c.since, until: ev.marks.length >= 10 ? ev.marks[9].date : '' };
      assert.ok(missed > 0);
      assert.equal(filterMatches(all, f).length, missed);
    });
    assert.equal(evaluateGoal({ key: 'dmg_given', line: 1000 }, all.filter(function (m) { return m.date > dateAt(4); }), 10).marks.length, 10);
    assert.ok(evaluateGoal({ key: 'burst' }, all.filter(function (m) { return m.date > dateAt(30); }), 10).marks.length < 10);
  });
});

describe('対戦形式の絞り込み', function () {
  var matches = [makeMatch({ mode: 'shuffle' }), makeMatch({ mode: 'fixed' }), makeMatch({})];

  it('既定(all)は形式不明を含めて全件', function () {
    assert.strictEqual(filterMatches(matches, emptyFilters()).length, 3);
    assert.strictEqual(hasActiveFilters(emptyFilters()), false);
  });

  it('形式を選ぶとその形式だけになり、適用中の条件に出る', function () {
    var f = Object.assign(emptyFilters(), { mode: 'fixed' });
    assert.deepStrictEqual(filterMatches(matches, f).map(function (m) { return m.mode; }), ['fixed']);
    assert.strictEqual(hasActiveFilters(f), true);
    assert.deepStrictEqual(appliedFilterLabels(f), ['対戦形式: 固定']);
  });

  it('想定外の値はレポートの filterByMode と同じく絞らない', function () {
    var f = Object.assign(emptyFilters(), { mode: 'solo' });
    assert.strictEqual(filterMatches(matches, f).length, 3);
    assert.strictEqual(hasActiveFilters(f), false);
  });
});

describe('メモがある試合の絞り込み', function () {
  var notes = [{ id: 'n1', text: 't', enemies: ['シャアザク'], my_ms: '', date: '', pinned: false }];
  var hit = makeMatch({ date: '2025-06-15 14:30' });
  var miss = makeMatch({ date: '2025-06-15 15:00', opponent1_ms: 'ジオング', opponent2_ms: 'ゲルググ' });
  var f = Object.assign(emptyFilters(), { noteEnemies: true });

  it('noteEnemies で印のある試合だけ残る', function () {
    assert.deepStrictEqual(filterMatches([hit, miss], f, notes), [hit]);
  });
  it('noteEnemies のメモが自機を指定していると、自機が違う試合では残らない', function () {
    var mine = [Object.assign({}, notes[0], { my_ms: 'ザク' })];
    assert.deepStrictEqual(filterMatches([hit], f, mine), []);
    assert.deepStrictEqual(filterMatches([makeMatch({ ms: 'ザク' })], f, mine).length, 1);
  });
  it('敵機の無いメモでも、自機か僚機が合えば残る', function () {
    var own = [{ id: 'n2', text: 't', enemies: [], my_ms: 'ザク', partner_ms: '', date: '', pinned: false }];
    assert.deepStrictEqual(filterMatches([makeMatch({ ms: 'ザク' })], f, own).length, 1);
    assert.deepStrictEqual(filterMatches([hit], f, own), []);
  });
  it('noteEnemies で notes を渡さないと0件、noteEnemies が偽なら notes を見ない', function () {
    assert.deepStrictEqual(filterMatches([hit, miss], f), []);
    assert.deepStrictEqual(filterMatches([hit, miss], emptyFilters()), [hit, miss]);
  });
  it('noteEnemies は hasActiveFilters を真にし、適用中の文言が出る', function () {
    assert.strictEqual(hasActiveFilters(emptyFilters()), false);
    assert.strictEqual(hasActiveFilters(f), true);
    assert.ok(appliedFilterLabels(f).includes('メモがある試合'));
    assert.deepStrictEqual(appliedFilterLabels(emptyFilters()), []);
  });
  it('メモが使えないときは noteEnemies を外し、使えるときはそのまま返す', function () {
    assert.strictEqual(withNoteAvailability(f, false).noteEnemies, false);
    assert.strictEqual(withNoteAvailability(f, true), f);
    assert.strictEqual(f.noteEnemies, true);
  });
});

describe('熟練度・階級・スコア順位の絞り込み', function () {
  var run = function (m, patch) { return filterMatches(m, Object.assign(emptyFilters(), patch)); };

  it('proficiencyLabel は⭐/Master/Legendに変換し、未知は生値・空は空', function () {
    var cases = [['blue0', '⭐0'], ['blue5', '⭐5'], ['bronze1', '⭐6'], ['bronze5', '⭐10'], ['silver5', '⭐15'], ['gold2', '⭐17'], ['gold5', '⭐20'], ['master', 'Master'], ['legend', 'Legend']];
    cases.forEach(function (c) { assert.strictEqual(proficiencyLabel(c[0]), c[1]); });
    assert.strictEqual(proficiencyLabel('foo'), 'foo');
    assert.strictEqual(proficiencyLabel('gold6'), 'gold6');
    assert.strictEqual(proficiencyLabel('blue6'), 'blue6');
    assert.strictEqual(proficiencyLabel('bronze0'), 'bronze0');
    assert.strictEqual(proficiencyLabel(''), '');
    assert.strictEqual(proficiencyLabel(undefined), '');
  });

  it('collectMsOptions.proficiencies は序列順で空を出さない', function () {
    var ms = ['zzz', 'blue0', 'silver3', 'legend', 'aaa', 'gold1', '', 'gold1', 'master', 'blue4', 'bronze2'].map(function (p) { return makeMatch({ proficiency: p }); });
    var ps = collectMsOptions(ms).proficiencies;
    assert.deepStrictEqual(ps.map(function (o) { return o.name; }), ['legend', 'master', 'gold1', 'silver3', 'bronze2', 'blue4', 'blue0', 'aaa', 'zzz']);
    assert.deepStrictEqual(ps.map(function (o) { return o.label; }), ['Legend', 'Master', '⭐16', '⭐13', '⭐7', '⭐4', '⭐0', 'aaa', 'zzz']);
    assert.strictEqual(ps[2].matches, 2);
  });

  it('myProficiencyList は OR で絞る', function () {
    var ms = ['gold2', 'master', 'silver1'].map(function (p) { return makeMatch({ proficiency: p }); });
    assert.deepStrictEqual(run(ms, { myProficiencyList: ['gold2', 'silver1'] }).map(function (m) { return m.proficiency; }), ['gold2', 'silver1']);
  });

  it('myGradeList は段の境界で絞る', function () {
    var ms = [41, 40, 39, 38, 37, 25].map(function (g) { return makeMatch({ grade: g }); });
    var got = function (keys) { return run(ms, { myGradeList: keys }).map(function (m) { return m.grade; }); };
    assert.deepStrictEqual(got(['inf']), [41]);
    assert.deepStrictEqual(got(['e1']), [40, 39, 38]);
    assert.deepStrictEqual(got(['e4']), [37]);
    assert.deepStrictEqual(got(['ace']), [25]);
  });

  it('enemyGradeList は2人平均(切り捨て)で、片方欠落は除外', function () {
    var ms = [
      makeMatch({ opponent1_grade: 41, opponent2_grade: 36 }), // 38 → e1
      makeMatch({ opponent1_grade: 41, opponent2_grade: 35 }), // 38
      makeMatch({ opponent1_grade: 41, opponent2_grade: 34 }), // 37 → e4
      makeMatch({ opponent1_grade: 41 }),
    ];
    assert.strictEqual(run(ms, { enemyGradeList: ['e1'] }).length, 2);
    assert.strictEqual(run(ms, { enemyGradeList: ['e4'] }).length, 1);
  });

  it('scoreRankList は数値化して比較し、0/未定義は除外', function () {
    var ms = [1, 2, 3, 0, undefined].map(function (r) { return makeMatch({ score_ranking: r }); });
    assert.deepStrictEqual(run(ms, { scoreRankList: ['1', '2'] }).map(function (m) { return m.score_ranking; }), [1, 2]);
  });

  it('相方の熟練度・階級・順位で絞る', function () {
    var ms = [
      makeMatch({ partner_proficiency: 'gold2', partner_grade: 41, partner_score_ranking: 1 }),
      makeMatch({ partner_proficiency: 'blue3', partner_grade: 25, partner_score_ranking: 4 }),
      makeMatch({ partner_proficiency: 'master', partner_grade: 39, partner_score_ranking: 2 }),
    ];
    var pp = function (patch) { return run(ms, patch).map(function (m) { return m.partner_proficiency; }); };
    assert.deepStrictEqual(pp({ partnerProficiencyList: ['gold2', 'blue3'] }), ['gold2', 'blue3']);
    assert.deepStrictEqual(pp({ partnerGradeList: ['inf', 'e1'] }), ['gold2', 'master']);
    assert.deepStrictEqual(pp({ partnerScoreRankList: ['4'] }), ['blue3']);
    assert.deepStrictEqual(pp({ myProficiencyList: ['gold2'] }), [], '自機の条件は相方の値を見ない');
    var opts = collectMsOptions(ms).partnerProficiencies;
    assert.deepStrictEqual(opts.map(function (o) { return o.label; }), ['Master', '⭐17', '⭐3']);
  });

  it('欠落した旧試合は条件指定で除外され、未指定なら残る', function () {
    var ms = [makeMatch({})];
    assert.strictEqual(run(ms, {}).length, 1);
    ['myProficiencyList', 'myGradeList', 'enemyGradeList', 'scoreRankList', 'partnerProficiencyList', 'partnerGradeList', 'partnerScoreRankList'].forEach(function (k) {
      var p = {}; p[k] = [/Proficiency/.test(k) ? 'gold2' : /rank/i.test(k) ? '1' : 'inf'];
      assert.strictEqual(run(ms, p).length, 0, k);
    });
  });

  it('適用中の条件ラベルと hasActiveFilters', function () {
    var f = Object.assign(emptyFilters(), {
      myProficiencyList: ['gold2', 'master'], myGradeList: ['inf'], enemyGradeList: ['e1', 'ace'], scoreRankList: ['1', '2'],
      partnerProficiencyList: ['blue0'], partnerGradeList: ['ace'], partnerScoreRankList: ['3'],
    });
    assert.deepStrictEqual(appliedFilterLabels(f), ['自機熟練度: ⭐17 ほか1', '僚機熟練度: ⭐0', '自分の順位: 1位 ほか1', '相方の順位: 3位',
      '自分の階級: ∞', '相方の階級: Ace', '相手の階級: Extreme 1〜3 ほか1']);
    assert.deepStrictEqual(appliedFilterLabels(emptyFilters()), []);
    ['myProficiencyList', 'myGradeList', 'enemyGradeList', 'scoreRankList', 'partnerProficiencyList', 'partnerGradeList', 'partnerScoreRankList'].forEach(function (k) {
      var g = {}; g[k] = ['1'];
      assert.strictEqual(hasActiveFilters(Object.assign(emptyFilters(), g)), true, k);
    });
  });
});
