import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { shardOf } from './shard.js';
import { SCREENS, DARK_SCREENS, shotsOf } from './screens.js';

describe('shardOf', () => {
  it('分けたものを合わせると、全部が1回ずつになる', () => {
    const key = (x) => `${x.screen.id}-${x.theme}`;
    const all = shotsOf(SCREENS);
    [1, 2, 4, 7].forEach((total) => {
      const got = Array.from({ length: total }, (_, i) => shardOf(all, `${i + 1}/${total}`)).flat().map(key);
      assert.deepEqual(got.sort(), all.map(key).sort());
    });
  });

  it('指定が無ければ全部返し、形が違えば止める', () => {
    assert.equal(shardOf(SCREENS, undefined), SCREENS);
    ['0/4', '5/4', '1', 'a/b', '1/0'].forEach((spec) => assert.throws(() => shardOf(SCREENS, spec), /UI_CHECK_SHARD/, spec));
  });
});

describe('shotsOf', () => {
  it('全画面をライトで撮り、ダークは代表の画面だけ撮る', () => {
    const shots = shotsOf(SCREENS);
    const ids = (theme) => shots.filter((x) => x.theme === theme).map((x) => x.screen.id).sort();
    assert.deepEqual(ids('light'), SCREENS.map((s) => s.id).sort());
    assert.deepEqual(ids('dark'), [...DARK_SCREENS].sort(), '存在しない画面 id か重複がある');
  });

  it('端末がダークのときの配色の切り替えを確かめる画面は、ダークでも撮る', () => {
    const switching = SCREENS.filter((s) => s.ops.some((o) => o.colorScheme)).map((s) => s.id);
    assert.ok(switching.length > 0);
    ['mobile-theme-light', ...switching].forEach((id) => assert.ok(DARK_SCREENS.includes(id), id));
  });
});
