import { describe, it } from 'node:test';
import assert from 'node:assert';
import { foldWidth } from '../lib/text.js';

describe('foldWidth', () => {
  it('全角英数・記号・空白を半角に、大文字を小文字にする', () => {
    assert.strictEqual(foldWidth('ＡＢＣ１２３！　Ｚ'), 'abc123! z');
  });
  it('半角カナは全角カナにする', () => {
    assert.strictEqual(foldWidth('ｶﾞﾝﾀﾞﾑ'), 'ガンダム');
  });
  it('null・undefined は空文字、数値は文字列にする', () => {
    assert.strictEqual(foldWidth(null), '');
    assert.strictEqual(foldWidth(undefined), '');
    assert.strictEqual(foldWidth(3000), '3000');
  });
});
