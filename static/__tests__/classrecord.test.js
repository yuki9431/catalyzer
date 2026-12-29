import { describe, it } from 'node:test';
import assert from 'node:assert';
import { classRecordKD } from '../analysis/classrecord.js';
import { ClassRecordView } from '../components/classrecord.js';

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

describe('ClassRecordView', () => {
  function analyzed(count, total) {
    var find = function (v) {
      if (!v || typeof v !== 'object') return null;
      if (Array.isArray(v)) return v.reduce((a, c) => a || find(c), null);
      return v.props ? v.props.items || find(v.props.children) : null;
    };
    var it = find(ClassRecordView({ record: { total: { matches: total, wins: 0, win_rate: 0 }, counts: [] }, analyzedCount: count })).find((i) => i.label === '分析済みの試合');
    return [it.value, it.sub];
  }
  it('分析済みは割合でなく試合数で出し、通算を超えたら「通算N戦中」を付けない', () => {
    assert.deepStrictEqual(analyzed(60, 1200), ['60戦', '通算1,200戦中']);
    assert.deepStrictEqual(analyzed(120, 100), ['120戦', null]);
    assert.deepStrictEqual(analyzed(5, 0), ['5戦', null]);
  });
});
