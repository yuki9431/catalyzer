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

export function countByRank(list) {
  return RANKS.map(function (r) { return { rank: r, count: list.filter(function (t) { return rankOf(t.achieved) === r; }).length }; });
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
