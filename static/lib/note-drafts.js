// 書きかけのメモを端末に残す。新しいメモは入口によらず1件、編集はメモごとに1件(入口ごとに分けると、どこに残したか分からなくなる)。

import { draftToRequest, pinnedCount } from './notes.js';

export var NOTE_DRAFTS_KEY = 'catalyzer_note_drafts';
var MAX_DRAFTS = 20;

function slot(id) { return id || 'new'; }

// [{ slot, draft }] を新しい順に返す。別の利用者のものと壊れた項目は捨てる
function load(userKey) {
  try {
    var v = JSON.parse(localStorage.getItem(NOTE_DRAFTS_KEY));
    if (!v || !userKey || v.user_key !== userKey || !Array.isArray(v.items)) return [];
    return v.items.filter(function (x) { return x && typeof x.slot === 'string' && x.draft && typeof x.draft.text === 'string' && Array.isArray(x.draft.enemies); });
  } catch (e) { return []; }
}

function store(userKey, items) {
  try {
    if (items.length) localStorage.setItem(NOTE_DRAFTS_KEY, JSON.stringify({ user_key: userKey, items: items.slice(0, MAX_DRAFTS) }));
    else localStorage.removeItem(NOTE_DRAFTS_KEY);
  } catch (e) {}
}

function others(userKey, id) { return load(userKey).filter(function (x) { return x.slot !== slot(id); }); }

export function dropNoteDraft(userKey, id) {
  if (load(userKey).some(function (x) { return x.slot === slot(id); })) store(userKey, others(userKey, id));
}

// base は開いたときの内容。base から変わっていなければ書きかけではないので残さない
export function keepNoteDraft(userKey, draft, base) {
  if (!userKey) return;
  if (JSON.stringify(draftToRequest(draft)) === JSON.stringify(draftToRequest(base))) { dropNoteDraft(userKey, draft.id); return; }
  store(userKey, [{ slot: slot(draft.id), draft: draftToRequest(draft) }].concat(others(userKey, draft.id)));
}

// 残した書きかけ。無ければ null。ピン留めは、その間に上限まで埋まっていたら外す(外さないと保存できない理由が分からない)
export function restoreNoteDraft(userKey, id, notes, limits) {
  var hit = load(userKey).filter(function (x) { return x.slot === slot(id); })[0];
  if (!hit) return null;
  var full = !!(limits && limits.pinned_max) && pinnedCount(notes, id) >= limits.pinned_max;
  return Object.assign({ id: id || null }, draftToRequest(hit.draft), full ? { pinned: false } : {});
}
