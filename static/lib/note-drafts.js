// 書きかけのメモを端末に残す。新しいメモは入口によらず1件、編集はメモごとに1件(入口ごとに分けると、どこに残したか分からなくなる)。
// components/notes.js へは app.js の NOTES_ACTIONS.drafts として渡す。

import { draftToRequest, noteTargetLabel, pinnedCount } from './notes.js';

export var NOTE_DRAFTS_KEY = 'catalyzer_note_drafts';
var MAX_DRAFTS = 20;
var FIELDS = ['text', 'enemies', 'my_ms', 'partner_ms', 'date', 'pinned'];

function slot(id) { return id || 'new'; }
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function isDraft(d) { return !!d && typeof d.text === 'string' && Array.isArray(d.enemies); }

// [{ slot, draft, base }] を新しい順に返す。別の利用者のものと壊れた項目は捨てる
function load(userKey) {
  try {
    var v = JSON.parse(localStorage.getItem(NOTE_DRAFTS_KEY));
    if (!v || !userKey || v.user_key !== userKey || !Array.isArray(v.items)) return [];
    return v.items.filter(function (x) { return x && typeof x.slot === 'string' && isDraft(x.draft) && isDraft(x.base); });
  } catch (e) { return []; }
}

function store(userKey, items) {
  try {
    if (items.length) localStorage.setItem(NOTE_DRAFTS_KEY, JSON.stringify({ user_key: userKey, items: items.slice(0, MAX_DRAFTS) }));
    else localStorage.removeItem(NOTE_DRAFTS_KEY);
  } catch (e) {}
}

function find(userKey, key) { return load(userKey).filter(function (x) { return x.slot === key; })[0] || null; }
function without(userKey, key) { return load(userKey).filter(function (x) { return x.slot !== key; }); }

// 取り出して消す。無ければ null
export function takeNoteDraft(userKey, id) {
  var hit = find(userKey, slot(id));
  if (hit) store(userKey, without(userKey, slot(id)));
  return hit;
}

// 取り出したものを戻す。その間に新しく書かれていれば、そちらを残す
export function putBackNoteDraft(userKey, item) {
  if (userKey && item && !find(userKey, item.slot)) store(userKey, [item].concat(load(userKey)));
}

// base は開いたときの内容。base から変わっていないものと、本文の無い新しいメモは残さない
export function keepNoteDraft(userKey, draft, base) {
  if (!userKey) return;
  var d = draftToRequest(draft), b = draftToRequest(base);
  if (same(d, b) || (!draft.id && !d.text)) { takeNoteDraft(userKey, draft.id); return; }
  store(userKey, [{ slot: slot(draft.id), draft: d, base: b }].concat(without(userKey, slot(draft.id))));
}

// 開いた内容 opened に書きかけを戻す { draft, message }。無ければ null。
// 編集は、書きかけで変えた項目だけを今のメモに重ねる(その後のピン留めや、別の端末での更新を巻き戻さない)
export function restoreNoteDraft(userKey, opened, notes, limits) {
  var hit = find(userKey, slot(opened.id));
  if (!hit) return null;
  var now = draftToRequest(opened), out = Object.assign({}, hit.draft), clash = false;
  if (opened.id) {
    FIELDS.forEach(function (f) {
      if (same(hit.draft[f], hit.base[f])) out[f] = now[f];
      else if (!same(now[f], hit.base[f]) && !same(now[f], hit.draft[f])) clash = true;
    });
  }
  if (same(out, now)) { takeNoteDraft(userKey, opened.id); return null; }
  var unpin = out.pinned && !!(limits && limits.pinned_max) && pinnedCount(notes, opened.id) >= limits.pinned_max;
  if (unpin) out.pinned = false;
  return {
    draft: Object.assign({ id: opened.id || null }, out),
    message: (opened.id ? '書きかけの内容を戻しました。' : '書きかけのメモ（' + noteTargetLabel(out) + '）を戻しました。')
      + (clash ? '書いている間に、このメモは別の場所で変更されています。保存すると、その変更は消えます。' : '')
      + (unpin ? 'ピン留めは上限に達しているため外しました。' : ''),
  };
}

export var NOTE_DRAFTS = { take: takeNoteDraft, putBack: putBackNoteDraft, keep: keepNoteDraft, restore: restoreNoteDraft };
