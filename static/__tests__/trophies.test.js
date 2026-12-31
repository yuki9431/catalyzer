import { describe, it, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { TROPHY_KEY, TROPHY_KINDS, createTrophyStore, loadTrophies, mergeTrophies, nextRank, rankOf, saveTrophies, trophyFrom, trophyNews, trophyShelf, unsavedTrophies } from '../lib/trophies.js';

function trophy(over) { return Object.assign({ title: '与ダメ1200以上を取る', goal_key: 'dmg_given', ms: '', since: '2026-10-01 20:00', completed: '2026-10-02 21:00', achieved: 8 }, over); }
function result(n, achieved) {
  return { achieved: achieved, marks: Array.from({ length: n }, function (_, i) { return { date: '2026-10-02 20:' + String(i).padStart(2, '0'), ok: i < achieved }; }) };
}
var FOCUS = { goal: { key: 'dmg_given', line: 1200 }, title: '与ダメ1200以上を取る', since: '2026-10-01 20:00' };

describe('トロフィーの段階', function () {
  it('10戦中6・8・10戦の達成で上がる', function () {
    assert.deepEqual([5, 6, 7, 8, 9, 10].map(function (n) { var r = rankOf(n); return r && r.key; }), [null, 'bronze', 'bronze', 'silver', 'silver', 'gold']);
  });
  it('10戦そろって6戦以上達成したときだけ作る', function () {
    assert.equal(trophyFrom(FOCUS, '', result(9, 9)), null);
    assert.equal(trophyFrom(FOCUS, '', result(10, 5)), null);
    assert.deepEqual(trophyFrom(FOCUS, 'ザク', result(10, 6)), trophy({ ms: 'ザク', completed: '2026-10-02 20:09', achieved: 6 }));
    assert.equal(trophyFrom(FOCUS, null, result(10, 10)).ms, '');
  });
});

describe('トロフィーの一覧', function () {
  it('同じ挑戦は1つにまとめ、新しい順に並べ、壊れた値は捨てる', function () {
    var old = trophy({ since: '2026-09-01 20:00', completed: '2026-09-02 21:00' });
    var list = mergeTrophies([old, null, { title: 'x' }, trophy({ since: 'z', achieved: 3 })], [trophy(), trophy({ achieved: 6 })]);
    assert.deepEqual(list, [trophy(), old]);
  });
  it('サーバーに無い分だけを送り直す', function () {
    var other = trophy({ ms: 'ザク' });
    assert.deepEqual(unsavedTrophies([trophy(), other], [trophy()]), [other]);
  });
  it('棚は種類ごとに一番上の段階と記録をまとめ、今は出していない種類は持っているときだけ足す', function () {
    var a = trophy({ achieved: 6 }), b = trophy({ since: '2026-11-01 20:00', achieved: 10 }), old = trophy({ goal_key: 'deaths', title: '2落ちしない' });
    assert.deepEqual(trophyShelf([]).map(function (k) { return [k.key, k.best]; }), TROPHY_KINDS.map(function (k) { return [k.key, null]; }));
    var shelf = trophyShelf([b, a, old]);
    assert.equal(shelf.length, TROPHY_KINDS.length + 1);
    assert.deepEqual(shelf.filter(function (k) { return k.best; }).map(function (k) { return [k.key, k.best.key, k.items.length, k.retired]; }), [['dmg_given', 'gold', 2, false], ['deaths', 'silver', 1, true]]);
  });
  it('次に目指す段階は1つ上。ゴールドなら無い', function () {
    assert.deepEqual([null, 6, 8, 10].map(function (n) { var r = nextRank(n && rankOf(n)); return r && r.key; }), ['bronze', 'silver', 'gold', null]);
  });
  it('獲得の知らせは、初めて・昇格・同じ段階を分ける', function () {
    var before = trophy({ since: 'a', achieved: 8 }), other = trophy({ goal_key: 'burst', achieved: 10 });
    function news(list, n) { var r = trophyNews(list, trophy({ achieved: n })); return [r.rank.key, r.before && r.before.key, r.promoted, r.count]; }
    assert.deepEqual([news([other], 6), news([before], 10), news([before], 8), news([before], 6)], [['bronze', null, false, 1], ['gold', 'silver', true, 2], ['silver', 'silver', false, 2], ['bronze', 'silver', false, 2]]);
  });
});

describe('端末への保存', function () {
  afterEach(function () { delete globalThis.localStorage; });
  it('同じ利用者の分だけを読み、壊れていれば空にする', function () {
    var store = {};
    globalThis.localStorage = { getItem: function (k) { return k in store ? store[k] : null; }, setItem: function (k, v) { store[k] = v; } };
    saveTrophies('a', [trophy()]);
    assert.deepEqual([loadTrophies('a'), loadTrophies('b')], [[trophy()], []]);
    store[TROPHY_KEY] = '{';
    assert.deepEqual(loadTrophies('a'), []);
  });
});

describe('端末とサーバーの突き合わせ', function () {
  var server, opts, last;
  beforeEach(function () {
    var store = {};
    globalThis.localStorage = { getItem: function (k) { return k in store ? store[k] : null; }, setItem: function (k, v) { store[k] = v; } };
    server = { user: 'a', items: [], posts: [] };
    opts = { available: true, add: 200 };
    last = null;
  });
  afterEach(function () { delete globalThis.localStorage; });
  function open(key) {
    return createTrophyStore(key || 'a', {
      available: function () { return opts.available; },
      list: function () { return Promise.resolve({ status: opts.list || 200, body: { user_key: server.user, trophies: server.items.slice() } }); },
      add: function (t) { server.posts.push(t); if (opts.add === 200) server.items.push(t); return Promise.resolve({ status: opts.add }); },
    }, function (s) { last = s; });
  }
  var T1 = trophy(), T2 = trophy({ ms: 'ザク' }), T3 = trophy({ ms: 'ジム' });

  it('獲得を端末とサーバーに1回だけ保存し、送るときは利用者を添える', async function () {
    var s = open();
    await s.sync();
    await s.award(T1);
    await s.award(T1);
    assert.deepEqual(server.posts, [Object.assign({ user_key: 'a' }, T1)]);
    assert.deepEqual([last.status, loadTrophies('a')], ['synced', [T1]]);
  });
  it('サーバーの分と端末の分を合わせ、サーバーに無い分だけを送る', async function () {
    server.items = [T1];
    saveTrophies('a', [T1, T2]);
    await open().sync();
    assert.deepEqual(server.posts.map(function (t) { return t.ms; }), ['ザク']);
    assert.equal(loadTrophies('a').length, 2);
  });
  it('一時的な失敗は未送信として残し、次の機会に送り直す', async function () {
    var s = open();
    opts.add = 503;
    await s.award(T1);
    assert.deepEqual([last.status, server.posts.length], ['pending', 1]);
    opts.add = 200;
    await s.sync();
    assert.deepEqual([last.status, server.items.length], ['synced', 1]);
  });
  it('一覧を読めなかったときは、未保存ではなく読み込みの失敗とする', async function () {
    var s = open();
    assert.equal(s.state().status, 'loading');
    opts.list = 500;
    await s.sync();
    assert.deepEqual([last.status, server.posts], ['error', []]);
    opts.list = 200;
    await s.sync();
    assert.equal(last.status, 'synced');
  });
  it('断られた分は繰り返し送らず、残りは送る', async function () {
    var s = open();
    opts.add = 409;
    await s.award(T1);
    opts.add = 200;
    await s.award(T2);
    await s.sync();
    assert.deepEqual([server.posts.length, server.items.length, last.status], [2, 1, 'pending']);
  });
  it('応答が別の利用者のものなら、何も送らず取り込まない', async function () {
    server.user = 'b'; server.items = [T2];
    var s = open();
    await s.award(T1);
    assert.deepEqual([server.posts, loadTrophies('a')], [[], [T1]]);
  });
  it('ログイン状態を保持していなければ、端末にだけ残す', async function () {
    opts.available = false;
    await open().award(T1);
    assert.deepEqual([server.posts, last.status, loadTrophies('a')], [[], 'local', [T1]]);
  });
  it('閉じた後に届いた応答では、端末の保存を書き換えない', async function () {
    server.items = [T1];
    var s = open(), p = s.sync();
    s.close();
    await p;
    assert.deepEqual(loadTrophies('a'), []);
  });
  it('同期を終えた後に別のタブで増えた未送信分も、次の同期で送る', async function () {
    var s = open();
    await s.sync();
    saveTrophies('a', [T3]);
    await s.sync();
    assert.deepEqual([server.posts.map(function (t) { return t.ms; }), last.list.length, last.status], [['ジム'], 1, 'synced']);
  });
  it('別のタブで増えた分を消さない', async function () {
    opts.available = false;
    var s = open();
    saveTrophies('a', [T3]);
    assert.deepEqual([s.has(T3), s.has(T1)], [true, false]);
    await s.award(T1);
    assert.equal(s.has(T1), true);
    assert.equal(loadTrophies('a').length, 2);
  });
});
