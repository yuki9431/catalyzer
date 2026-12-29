import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NOTE_DRAFTS_KEY, dropNoteDraft, keepNoteDraft, restoreNoteDraft } from '../lib/note-drafts.js';
import { defaultDraft } from '../lib/notes.js';

var store;
beforeEach(function () {
  store = {};
  globalThis.localStorage = { getItem: function (k) { return k in store ? store[k] : null; }, setItem: function (k, v) { store[k] = v; }, removeItem: function (k) { delete store[k]; } };
});
afterEach(function () { delete globalThis.localStorage; });

var BASE = defaultDraft({ enemies: ['ザク'], my_ms: 'ジム', date: '2026-10-01' });
function edited(p) { return Object.assign({}, BASE, p); }

describe('書きかけのメモ', function () {
  it('新しいメモは、別の入口から開いても戻る', function () {
    keepNoteDraft('a', edited({ text: '着地を見る', partner_ms: 'ドム' }), BASE);
    assert.deepEqual(restoreNoteDraft('a', null, [], null), edited({ text: '着地を見る', partner_ms: 'ドム' }));
    assert.equal(restoreNoteDraft('a', 'n1', [], null), null);
  });
  it('編集中のメモは、メモごとに戻る', function () {
    var n1 = edited({ id: 'n1', text: '元1' }), n2 = edited({ id: 'n2', text: '元2' });
    keepNoteDraft('a', Object.assign({}, n1, { text: '直し1' }), n1);
    keepNoteDraft('a', Object.assign({}, n2, { text: '直し2' }), n2);
    keepNoteDraft('a', edited({ text: '新規' }), BASE);
    assert.deepEqual(['n1', 'n2', null].map(function (id) { return restoreNoteDraft('a', id, [], null).text; }), ['直し1', '直し2', '新規']);
    dropNoteDraft('a', 'n1');
    assert.equal(restoreNoteDraft('a', 'n1', [], null), null);
    assert.equal(restoreNoteDraft('a', 'n2', [], null).text, '直し2');
  });
  it('開いたときの内容から変わっていなければ残さず、元に戻したら消す', function () {
    keepNoteDraft('a', edited({ enemies: ['ザク', ''], text: ' ' }), BASE);
    assert.equal(store[NOTE_DRAFTS_KEY], undefined);
    keepNoteDraft('a', edited({ text: 'x' }), BASE);
    keepNoteDraft('a', BASE, BASE);
    assert.equal(store[NOTE_DRAFTS_KEY], undefined);
  });
  it('別の利用者の書きかけは出さず、書いたら置き換える', function () {
    keepNoteDraft('a', edited({ text: 'a の' }), BASE);
    assert.equal(restoreNoteDraft('b', null, [], null), null);
    assert.equal(restoreNoteDraft('', null, [], null), null);
    keepNoteDraft('b', edited({ text: 'b の' }), BASE);
    assert.equal(restoreNoteDraft('a', null, [], null), null);
  });
  it('ピン留めの上限が埋まっていれば外す。自分がピン留め済みなら外さない', function () {
    var pins = [{ id: 'p1', pinned: true }, { id: 'n1', pinned: true }], limits = { pinned_max: 2 };
    keepNoteDraft('a', edited({ text: 'x', pinned: true }), BASE);
    keepNoteDraft('a', edited({ id: 'n1', text: 'x', pinned: true }), BASE);
    assert.equal(restoreNoteDraft('a', null, pins, limits).pinned, false);
    assert.equal(restoreNoteDraft('a', null, pins.slice(1), limits).pinned, true);
    assert.equal(restoreNoteDraft('a', 'n1', pins, limits).pinned, true);
  });
  it('古いものから捨てて20件に収める', function () {
    for (var i = 0; i < 21; i++) keepNoteDraft('a', edited({ id: 'n' + i, text: 'x' + i }), BASE);
    assert.equal(restoreNoteDraft('a', 'n0', [], null), null);
    assert.equal(restoreNoteDraft('a', 'n1', [], null).text, 'x1');
  });
  it('壊れた保存では何も戻さない', function () {
    ['{', 'null', '{"user_key":"a"}', '{"user_key":"a","items":[null,{"slot":"new"},{"slot":"new","draft":{"text":1}}]}'].forEach(function (v) {
      store[NOTE_DRAFTS_KEY] = v;
      assert.equal(restoreNoteDraft('a', null, [], null), null, v);
    });
  });
  it('保存・削除・ログアウトで消す配線がある', function () {
    var notes = readFileSync(new URL('../components/notes.js', import.meta.url), 'utf8');
    assert.match(notes, /if \(!fromRow\) dropNoteDraft\(userKey, d\.id\);/);
    assert.match(notes, /dropNoteDraft\(userKey, id\);/);
    var app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
    assert.ok(app.slice(app.indexOf('function clearUserState'), app.indexOf('function returnToLogin')).includes('NOTE_DRAFTS_KEY'));
  });
});
