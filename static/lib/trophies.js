// ミッションのトロフィーの純粋ロジックと端末への保存。形の上限はサーバー(internal/server/trophies.go)が正。

export var TROPHY_KEY = 'catalyzer_trophies';
export var TROPHY_MATCHES = 10;   // 1回の挑戦の試合数

// 上の段階から並べる。min は10戦中の達成数
export var RANKS = [
  { key: 'gold', label: 'ゴールド', min: 10 },
  { key: 'silver', label: 'シルバー', min: 8 },
  { key: 'bronze', label: 'ブロンズ', min: 6 },
];

export function rankOf(achieved) {
  return RANKS.find(function (r) { return achieved >= r.min; }) || null;
}

// 集める種類。ミッションの種類(goal_key)ごとに1つ
export var TROPHY_KINDS = [
  { key: 'burst', label: '1機目で覚醒する' },
  { key: 'fall_order', label: '先落ち・後落ちの順を守る' },
  { key: 'consecutive_fall', label: '順落ちしない' },
  { key: 'burst_death', label: '覚醒中に撃墜されない' },
  { key: 'ov_solo', label: 'オーバーリミットを覚醒と重ねる' },
  { key: 'last_cost_burst', label: '最後のコストで覚醒を使う' },
  { key: 'burst_count', label: '覚醒の回数を増やす' },
  { key: 'ex_dmg', label: 'EXダメを取る' },
  { key: 'dmg_taken', label: '被ダメを抑える' },
  { key: 'dmg_given', label: '与ダメを取る' },
];

function bestOf(items) {
  return items.length ? rankOf(Math.max.apply(null, items.map(function (t) { return t.achieved; }))) : null;
}

// 棚に並べる種類ごとの { key, label, best(段階。無ければ null), items(新しい順) }。今は出していない種類のものは、持っているときだけ後ろに足す
export function trophyShelf(list) {
  var known = {};
  TROPHY_KINDS.forEach(function (k) { known[k.key] = true; });
  var extra = [];
  list.forEach(function (t) { if (!known[t.goal_key]) { known[t.goal_key] = true; extra.push({ key: t.goal_key, label: t.title, retired: true }); } });
  return TROPHY_KINDS.concat(extra).map(function (k) {
    var items = list.filter(function (t) { return t.goal_key === k.key; });
    return { key: k.key, label: k.label, best: bestOf(items), items: items, retired: !!k.retired };
  });
}

// 今の一番上の段階から次に目指す段階。ゴールドなら null
export function nextRank(best) {
  var i = best ? RANKS.indexOf(best) : RANKS.length;
  return i > 0 ? RANKS[i - 1] : null;
}

// 獲得を知らせる内容。before はその種類でこれまで一番上の段階(初めてなら null)、count は今回を含む個数
export function trophyNews(list, t) {
  var items = list.filter(function (x) { return x.goal_key === t.goal_key && trophyId(x) !== trophyId(t); });
  var rank = rankOf(t.achieved), before = bestOf(items);
  return { trophy: t, rank: rank, before: before, promoted: !!before && rank.min > before.min, count: items.length + 1 };
}

// 挑戦の結果からトロフィーを作る。まだ10戦に届かないか、ブロンズに届かなければ null
export function trophyFrom(focus, ms, ev) {
  if (ev.marks.length < TROPHY_MATCHES || !rankOf(ev.achieved)) return null;
  return {
    title: focus.title, goal_key: focus.goal.key, ms: ms || '', since: focus.since,
    completed: ev.marks[TROPHY_MATCHES - 1].date, achieved: ev.achieved,
  };
}

// 同じ挑戦かどうか。サーバーの trophyID と同じ項目で比べる
export function trophyId(t) { return JSON.stringify([t.since, t.goal_key, t.ms, t.title]); }

function isTrophy(t) {
  return !!t && ['title', 'goal_key', 'ms', 'since', 'completed'].every(function (k) { return typeof t[k] === 'string'; }) && !!rankOf(t.achieved);
}

// 2つの一覧を合わせ、新しい順に並べる。同じ挑戦は先の一覧のものを残す
export function mergeTrophies(a, b) {
  var seen = {};
  return a.concat(b).filter(function (t) {
    if (!isTrophy(t) || seen[trophyId(t)]) return false;
    return (seen[trophyId(t)] = true);
  }).sort(function (x, y) { return x.completed < y.completed ? 1 : x.completed > y.completed ? -1 : 0; });
}

// list のうち saved に無いもの(サーバーへ送り直す分)
export function unsavedTrophies(list, saved) {
  var ids = {};
  saved.forEach(function (t) { ids[trophyId(t)] = true; });
  return list.filter(function (t) { return !ids[trophyId(t)]; });
}

export function loadTrophies(userKey) {
  try {
    var v = JSON.parse(localStorage.getItem(TROPHY_KEY));
    return v && v.user_key === userKey && Array.isArray(v.list) ? mergeTrophies(v.list, []) : [];
  } catch (e) { return []; }
}

export function saveTrophies(userKey, list) {
  try { localStorage.setItem(TROPHY_KEY, JSON.stringify({ user_key: userKey, list: list })); } catch (e) {}
}

// 端末とサーバーの突き合わせ。端末に必ず残し、ログイン状態を保持していればサーバーに無い分を1件ずつ送る。
// 送れなかった分は、次の sync(分析の完了時・開き直したとき・次の獲得時)で送り直す
export function createTrophyStore(userKey, api, onChange) {
  var list = loadTrophies(userKey), saved = null, refused = [], busy = false, failed = false, closed = false;
  function unsent() { return unsavedTrophies(list, saved.concat(refused)); }
  function status() {
    if (!api || !api.available()) return 'local';
    if (busy) return 'loading';
    if (saved === null) return failed ? 'error' : 'loading';
    return unsavedTrophies(list, saved).length ? 'pending' : 'synced';
  }
  function changed() { onChange({ list: list, status: status() }); }
  // 別のタブで増えた分を消さないよう、端末の保存と合わせてから書く
  function put(more) {
    list = mergeTrophies(more, mergeTrophies(list, loadTrophies(userKey)));
    saveTrophies(userKey, list);
  }
  async function exchange() {
    put([]); // 別のタブで増えた未送信分も送る
    if (saved === null) {
      var res = await api.list();
      if (closed || res.status !== 200 || !res.body || res.body.user_key !== userKey || !Array.isArray(res.body.trophies)) return;
      saved = res.body.trophies;
      put(saved);
    }
    for (var t = unsent()[0]; t; t = unsent()[0]) {
      var r = await api.add(Object.assign({ user_key: userKey }, t));
      if (closed) return;
      if (r.status === 200) saved = saved.concat([t]);
      // 何度送っても通らない(値が不正・件数の上限)
      else if (r.status === 400 || r.status === 409) refused.push(t);
      else return;
    }
  }
  function sync() {
    if (busy || closed || !userKey || !api || !api.available()) return Promise.resolve();
    busy = true;
    changed();
    return exchange().then(function () { busy = false; failed = saved === null; if (!closed) changed(); });
  }
  function award(t) {
    if (list.some(function (x) { return trophyId(x) === trophyId(t); })) return Promise.resolve();
    put([t]);
    changed();
    return sync();
  }
  // 別のタブで獲得した分も、持っているものとして扱う
  function has(t) { return list.concat(loadTrophies(userKey)).some(function (x) { return trophyId(x) === trophyId(t); }); }
  return { has: has, state: function () { return { list: list, status: status() }; }, sync: sync, award: award, close: function () { closed = true; } };
}
