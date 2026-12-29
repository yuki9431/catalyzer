import { describe, it } from 'node:test';
import assert from 'node:assert';
import { classRecordKD } from '../analysis/classrecord.js';

describe('classRecordKD', () => {
  it('敵撃破数/被撃破数を返す', () => {
    var counts = [{ label: '敵撃破数', value: 300, unit: '機' }, { label: '被撃破数', value: 200, unit: '機' }];
    assert.strictEqual(classRecordKD(counts), 1.5);
  });
  it('被撃破0や項目欠落ならnull', () => {
    assert.strictEqual(classRecordKD([{ label: '敵撃破数', value: 3 }, { label: '被撃破数', value: 0 }]), null);
    assert.strictEqual(classRecordKD([{ label: '敵撃破数', value: 3 }]), null);
    assert.strictEqual(classRecordKD(null), null);
  });
});
