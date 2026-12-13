import { describe, it } from 'node:test';
import assert from 'node:assert';
import { registerNotice, revokeNotice, logoutRevokeNotice, passkeyStatus, passkeyRow } from '../lib/passkey.js';

describe('registerNotice', () => {
  it('limit と failed は warn で出す', () => {
    var l = registerNotice('limit');
    assert.strictEqual(l.tone, 'warn');
    assert.ok(l.message.includes('上限の5件'));
    var f = registerNotice('failed');
    assert.strictEqual(f.tone, 'warn');
    assert.strictEqual(f.message, 'パスキーを登録できませんでした。次回もパスワードでログインしてください。');
  });
  it('registered / already / 未指定は出さない', () => {
    assert.strictEqual(registerNotice('registered'), null);
    assert.strictEqual(registerNotice('already'), null);
    assert.strictEqual(registerNotice(undefined), null);
  });
});

describe('revokeNotice', () => {
  it('local_only は warn、removed は info、none は出さない', () => {
    assert.strictEqual(revokeNotice('local_only').tone, 'warn');
    var lo = revokeNotice('local_only').message;
    assert.ok(lo.includes('削除は確認できませんでした') && !lo.includes('削除できませんでした'));
    assert.deepStrictEqual(revokeNotice('removed'), { tone: 'info', message: 'パスキーを解除しました。' });
    var f = revokeNotice('failed');
    assert.strictEqual(f.tone, 'warn');
    assert.ok(f.message.includes('保存したパスキーを削除できませんでした'));
    assert.strictEqual(revokeNotice('none'), null);
  });
});

describe('logoutRevokeNotice', () => {
  it('結果が取れないときは断定しない warn を出す', () => {
    for (var args of [[0, null], [500, { error: 'x' }], [200, null], [200, 'text']]) {
      var n = logoutRevokeNotice(args[0], args[1]);
      assert.strictEqual(n.tone, 'warn');
      assert.ok(n.message.includes('解除を確認できませんでした'));
    }
  });
  it('結果が取れたときは revokeNotice と同じ', () => {
    assert.strictEqual(logoutRevokeNotice(200, { ok: 'true', passkey: 'local_only' }).tone, 'warn');
    assert.strictEqual(logoutRevokeNotice(200, { ok: 'true' }), null);
  });
});

describe('passkeyStatus', () => {
  it('200 で available のときだけ状態を返し、エラーは未登録と確定させない', () => {
    assert.deepStrictEqual(passkeyStatus({ status: 200, body: { available: true, registered: true } }), { available: true, registered: true });
    assert.strictEqual(passkeyStatus({ status: 500, body: { error: 'x' } }), null);
    assert.strictEqual(passkeyStatus({ status: 0, body: null }), null);
    assert.strictEqual(passkeyStatus({ status: 200, body: { available: false, registered: false } }), null);
  });
});

describe('passkeyRow', () => {
  it('登録済みのときだけ解除できる', () => {
    var on = passkeyRow(true), off = passkeyRow(false);
    assert.strictEqual(on.main, 'パスキー');
    assert.ok(on.sub.startsWith('登録済み'));
    assert.ok(on.sub.includes('パスキーで自動で入り直します'));
    assert.strictEqual(on.canRevoke, true);
    assert.ok(off.sub.includes('パスキーを登録'));
    assert.strictEqual(off.canRevoke, false);
  });
});
