// 画面ごとの案内を見たかの記録。利用者ではなく端末ごとに持ち、ログアウトしても消さない

export var GUIDE_SEEN_KEY = 'catalyzer_guide_seen';

// 保存に失敗しても、開いている間は同じ案内を繰り返さない
var closed = {};

function load() {
  try { var v = JSON.parse(localStorage.getItem(GUIDE_SEEN_KEY)); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; }
}

export function tourSeen(view) { return !!closed[view] || !!load()[view]; }

export function markTourSeen(view) {
  closed[view] = true;
  try { localStorage.setItem(GUIDE_SEEN_KEY, JSON.stringify(Object.assign(load(), { [view]: 1 }))); } catch (e) {}
}

// 全部の画面の案内を、次に開いたときにもう一度出す
export function resetTours() {
  closed = {};
  try { localStorage.removeItem(GUIDE_SEEN_KEY); } catch (e) {}
}
