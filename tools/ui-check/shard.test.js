import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { shardOf } from './shard.js';
import { SCREENS } from './screens.js';

describe('shardOf', () => {
  it('分けた画面を合わせると、全画面が1回ずつになる', () => {
    [1, 2, 4, 7].forEach((total) => {
      const ids = Array.from({ length: total }, (_, i) => shardOf(SCREENS, `${i + 1}/${total}`)).flat().map((s) => s.id);
      assert.deepEqual(ids.sort(), SCREENS.map((s) => s.id).sort());
    });
  });

  it('指定が無ければ全部返し、形が違えば止める', () => {
    assert.equal(shardOf(SCREENS, undefined), SCREENS);
    ['0/4', '5/4', '1', 'a/b', '1/0'].forEach((spec) => assert.throws(() => shardOf(SCREENS, spec), /UI_CHECK_SHARD/, spec));
  });
});
