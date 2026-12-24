import { describe, it } from 'node:test';
import assert from 'node:assert';
import { foldSearch } from '../lib/text.js';

describe('foldSearch', () => {
  it('全角英数・記号・空白を半角に、大文字を小文字にする', () => {
    assert.strictEqual(foldSearch('ＡＢＣ１２３！　Ｚ'), 'abc123! z');
  });
  it('半角カナは全角カナにする', () => {
    assert.strictEqual(foldSearch('ｶﾞﾝﾀﾞﾑ'), 'ガンダム');
  });
  it('ひらがなはカタカナに寄せる。長音・カタカナ・漢字はそのまま', () => {
    assert.strictEqual(foldSearch('がるーだ零'), 'ガルーダ零');
    assert.strictEqual(foldSearch('ゔぁ'), 'ヴァ');
    assert.strictEqual(foldSearch('シャア'), 'シャア');
  });
  it('null・undefined は空文字、数値は文字列にする', () => {
    assert.strictEqual(foldSearch(null), '');
    assert.strictEqual(foldSearch(undefined), '');
    assert.strictEqual(foldSearch(3000), '3000');
  });
});
