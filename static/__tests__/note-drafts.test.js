import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NOTE_DRAFTS_KEY, keepNoteDraft, putBackNoteDraft, restoreNoteDraft, takeNoteDraft } from '../lib/note-drafts.js';
import { defaultDraft } from '../lib/notes.js';

var store;
beforeEach(function () {
  store = {};
  globalThis.localStorage = { getItem: function (k) { return k in store ? store[k] : null; }, setItem: function (k, v) { store[k] = v; }, removeItem: function (k) { delete store[k]; } };
});
afterEach(function () { delete globalThis.localStorage; });

var BASE = defaultDraft({ enemies: ['ザク'], my_ms: 'ジム', date: '2026-10-01' });
function edited(p) { return Object.assign({}, BASE, p); }
function restored(user, opened, notes, limits) { var r = restoreNoteDraft(user, opened, notes || [], limits); return r && r.draft; }

describe('書きかけのメモ', function () {
  it('新しいメモは、別の試合から開いても対象ごと戻し、対象を案内に出す', function () {
    keepNoteDraft('a', edited({ text: '着地を見る', partner_ms: 'ドム' }), BASE);
    var r = restoreNoteDraft('a', defaultDraft({ enemies: ['ガルーダ'] }), [], null);
    assert.deepEqual(r.draft, edited({ text: '着地を見る', partner_ms: 'ドム' }));
    assert.equal(r.message, '書きかけのメモ（10/1 ザク）を戻しました。');
    assert.equal(restoreNoteDraft('a', edited({ id: 'n1' }), [], null), null);
  });
  it('編集中のメモは、メモごとに戻る', function () {
    var n1 = edited({ id: 'n1', text: '元1' }), n2 = edited({ id: 'n2', text: '元2' });
    keepNoteDraft('a', Object.assign({}, n1, { text: '直し1' }), n1);
    keepNoteDraft('a', Object.assign({}, n2, { text: '直し2' }), n2);
    keepNoteDraft('a', edited({ text: '新規' }), BASE);
    assert.deepEqual([n1, n2, BASE].map(function (o) { return restored('a', o).text; }), ['直し1', '直し2', '新規']);
    assert.equal(restoreNoteDraft('a', n1, [], null).message, '書きかけの内容を戻しました。');
  });
  it('編集は変えた項目だけを今のメモに重ね、同じ項目が変わっていたら知らせる', function () {
    var n1 = edited({ id: 'n1', text: '元' });
    keepNoteDraft('a', Object.assign({}, n1, { text: '直し' }), n1);
    var r = restoreNoteDraft('a', Object.assign({}, n1, { pinned: true, partner_ms: 'ドム' }), [], null);
    assert.deepEqual([r.draft.text, r.draft.pinned, r.draft.partner_ms], ['直し', true, 'ドム']);
    assert.doesNotMatch(r.message, /別の場所/);
    r = restoreNoteDraft('a', Object.assign({}, n1, { text: '別の端末の直し' }), [], null);
    assert.equal(r.draft.text, '直し');
    assert.match(r.message, /別の場所で変更されています/);
  });
  it('書きかけが今のメモと同じ内容になっていれば、戻さずに消す', function () {
    var n1 = edited({ id: 'n1', text: '元' });
    keepNoteDraft('a', Object.assign({}, n1, { text: '直し' }), n1);
    assert.equal(restoreNoteDraft('a', Object.assign({}, n1, { text: '直し' }), [], null), null);
    assert.equal(store[NOTE_DRAFTS_KEY], undefined);
  });
  it('変わっていないものと、本文の無い新しいメモは残さない', function () {
    keepNoteDraft('a', edited({ text: 'x' }), BASE);
    keepNoteDraft('a', edited({ enemies: ['ザク', 'ドム'], text: ' ' }), BASE);
    assert.equal(store[NOTE_DRAFTS_KEY], undefined);
    var n1 = edited({ id: 'n1', text: '元' });
    keepNoteDraft('a', Object.assign({}, n1, { text: '' }), n1);
    assert.equal(restored('a', n1).text, '');
    keepNoteDraft('a', Object.assign({}, n1, { enemies: ['ザク', ''] }), n1);
    assert.equal(store[NOTE_DRAFTS_KEY], undefined);
  });
  it('保存の間は取り出しておき、失敗したら戻す。その間に書いたものは上書きしない', function () {
    keepNoteDraft('a', edited({ text: '送った分' }), BASE);
    var item = takeNoteDraft('a', null);
    assert.equal(restoreNoteDraft('a', BASE, [], null), null);
    putBackNoteDraft('a', item);
    assert.equal(restored('a', BASE).text, '送った分');
    item = takeNoteDraft('a', null);
    keepNoteDraft('a', edited({ text: '次の分' }), BASE);
    putBackNoteDraft('a', item);
    putBackNoteDraft('a', null);
    assert.equal(restored('a', BASE).text, '次の分');
  });
  it('別の利用者の書きかけは出さない', function () {
    keepNoteDraft('a', edited({ text: 'a の' }), BASE);
    assert.equal(restoreNoteDraft('b', BASE, [], null), null);
    assert.equal(restoreNoteDraft('', BASE, [], null), null);
    assert.equal(takeNoteDraft('b', null), null);
    keepNoteDraft('b', edited({ text: 'b の' }), BASE);
    assert.equal(restoreNoteDraft('a', BASE, [], null), null);
  });
  it('ピン留めの上限が埋まっていれば外して知らせる。自分がピン留め済みなら外さない', function () {
    var pins = [{ id: 'p1', pinned: true }, { id: 'n1', pinned: true }], limits = { pinned_max: 2 };
    keepNoteDraft('a', edited({ text: 'x', pinned: true }), BASE);
    var r = restoreNoteDraft('a', BASE, pins, limits);
    assert.equal(r.draft.pinned, false);
    assert.match(r.message, /ピン留めは上限/);
    r = restoreNoteDraft('a', BASE, pins.slice(1), limits);
    assert.equal(r.draft.pinned, true);
    assert.doesNotMatch(r.message, /ピン留め/);
    var n1 = edited({ id: 'n1', text: '元', pinned: true });
    keepNoteDraft('a', Object.assign({}, n1, { text: 'x' }), n1);
    assert.equal(restored('a', n1, pins, limits).pinned, true);
  });
  it('古いものから捨てて20件に収める', function () {
    for (var i = 0; i < 21; i++) keepNoteDraft('a', edited({ id: 'n' + i, text: 'x' + i }), BASE);
    assert.equal(restoreNoteDraft('a', edited({ id: 'n0' }), [], null), null);
    assert.equal(restored('a', edited({ id: 'n1' })).text, 'x1');
  });
  it('壊れた保存では何も戻さない', function () {
    ['{', 'null', '{"user_key":"a"}', '{"user_key":"a","items":[null,{"slot":"new"},{"slot":"new","draft":{"text":1}},{"slot":"new","draft":{"text":"x","enemies":[]}}]}'].forEach(function (v) {
      store[NOTE_DRAFTS_KEY] = v;
      assert.equal(restoreNoteDraft('a', BASE, [], null), null, v);
    });
  });
});
