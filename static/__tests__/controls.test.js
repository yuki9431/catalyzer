import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { msChipLabel } from '../components/report/controls.js';

describe('msChipLabel', function () {
  it('相方を選ばなければ機体と形式を名乗る', function () {
    assert.deepEqual([msChipLabel(null, 'all'), msChipLabel('A', 'all'), msChipLabel('A', 'shuffle'), msChipLabel(null, 'fixed')], ['機体・形式', '1機選択', '1機・シャフ', '固定']);
  });
  it('相方を選んだら、他にも選んでいれば件数だけを出す', function () {
    assert.deepEqual([msChipLabel(null, 'all', 'player:x'), msChipLabel(null, 'fixed', 'player:x'), msChipLabel('A', 'fixed', 'player:x')], ['相方1人', '絞り込み2件', '絞り込み3件']);
  });
});
