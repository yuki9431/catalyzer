// 使い方の案内を見たかの記録。利用者ではなく端末ごとに持ち、ログアウトしても消さない

export var GUIDE_SEEN_KEY = 'catalyzer_guide_seen';

// localStorage が使えない端末では毎回出てしまうので、見たものとして扱う
export function guideSeen() {
  try { return !!localStorage.getItem(GUIDE_SEEN_KEY); } catch (e) { return true; }
}

export function markGuideSeen() {
  try { localStorage.setItem(GUIDE_SEEN_KEY, '1'); } catch (e) {}
}
