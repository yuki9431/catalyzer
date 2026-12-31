import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert';
import { requestJSON, apiError, failureMessage, NETWORK_ERROR, SERVER_ERROR, UNKNOWN_ERROR } from '../lib/request.js';

var origFetch = globalThis.fetch;
afterEach(function () { globalThis.fetch = origFetch; });
function stub(fn) { globalThis.fetch = async function () { return fn(); }; }

function response(status, text) { return { status: status, ok: status < 400, json: async function () { return JSON.parse(text); } }; }

async function failure(fn) {
  stub(fn);
  try { await requestJSON('/status/x'); } catch (e) { return e; }
  assert.fail('失敗するはず');
}

describe('requestJSON(#875)', function () {
  it('応答と本文を返す。エラーの応答も JSON なら呼び出し側に任せる', async function () {
    stub(function () { return response(404, '{"error":"x"}'); });
    var r = await requestJSON('/status/x');
    assert.strictEqual(r.res.status, 404);
    assert.deepStrictEqual(r.data, { error: 'x' });
  });
  it('通信の失敗は、ブラウザの文言ではなく日本語で、やり直しを案内する', async function () {
    var e = await failure(function () { throw new TypeError('Failed to fetch'); });
    assert.strictEqual(failureMessage(e), NETWORK_ERROR);
    assert.strictEqual(e.retry, true);
  });
  it('JSON でない応答も日本語にする', async function () {
    var e = await failure(function () { return response(503, 'Service Unavailable'); });
    assert.strictEqual(failureMessage(e), SERVER_ERROR);
    assert.strictEqual(e.retry, true);
    e = await failure(function () { return response(200, '{"id":'); });
    assert.strictEqual(failureMessage(e), NETWORK_ERROR);
  });
});

describe('apiError・failureMessage(#875)', function () {
  it('サーバーの文言を出し、消えたジョブだけやり直しを案内する。セッション切れとは扱わない', function () {
    var lost = apiError({ status: 404 }, { error: '中断しました' });
    assert.strictEqual(failureMessage(lost), '中断しました');
    assert.deepStrictEqual([lost.tone, lost.retry, !!lost.expired], ['error', true, false]);
    assert.strictEqual(apiError({ status: 409 }, { error: 'x' }).tone, 'info');
    assert.strictEqual(apiError({ status: 503 }, { error: 'x' }).retry, false);
  });
  it('想定外の例外は英語のまま出さない', function () {
    var orig = console.error, logged = [];
    console.error = function (e) { logged.push(e); };
    try {
      var e = new TypeError('Cannot read properties of undefined');
      assert.strictEqual(failureMessage(e), UNKNOWN_ERROR);
      assert.deepStrictEqual(logged, [e]);
    } finally { console.error = orig; }
  });
  it('画面の文言に英語と「セッション」を含まない', function () {
    [NETWORK_ERROR, SERVER_ERROR, UNKNOWN_ERROR].forEach(function (s) { assert.doesNotMatch(s, /[A-Za-z]|セッション/); });
  });
});
