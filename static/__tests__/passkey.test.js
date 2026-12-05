import { describe, it } from 'node:test';
import assert from 'node:assert';
import { registerNotice, revokeNotice, passkeyRow } from '../lib/passkey.js';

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
    assert.ok(revokeNotice('local_only').message.includes('パスキー設定から削除してください'));
    assert.deepStrictEqual(revokeNotice('removed'), { tone: 'info', message: 'パスキーを解除しました。' });
    var f = revokeNotice('failed');
    assert.strictEqual(f.tone, 'warn');
    assert.ok(f.message.includes('保存したパスキーを削除できませんでした'));
    assert.strictEqual(revokeNotice('none'), null);
  });
});

describe('passkeyRow', () => {
  it('登録済みのときだけ解除できる', () => {
    var on = passkeyRow(true), off = passkeyRow(false);
    assert.strictEqual(on.main, 'パスキー');
    assert.ok(on.sub.startsWith('登録済み'));
    assert.ok(on.sub.includes('ログイン状態の保持(30日間)の範囲内でパスキーで入り直します'));
    assert.strictEqual(on.canRevoke, true);
    assert.ok(off.sub.includes('パスキーを登録'));
    assert.strictEqual(off.canRevoke, false);
  });
});
