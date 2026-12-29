import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert';
import { calendarMonth } from '../components/ui.js';

var ORIGINAL_TZ = process.env.TZ;

describe('calendarMonth', () => {
  afterEach(() => { if (ORIGINAL_TZ === undefined) delete process.env.TZ; else process.env.TZ = ORIGINAL_TZ; });

  ['Asia/Tokyo', 'UTC', 'America/Los_Angeles', 'Pacific/Kiritimati'].forEach((tz) => {
    it(tz + ' でも選んだ開始日の月を開く', () => {
      process.env.TZ = tz;
      assert.deepStrictEqual(calendarMonth('2026-06-01', new Date()), { year: 2026, month: 5 });
      assert.deepStrictEqual(calendarMonth('2026-01-01', new Date()), { year: 2026, month: 0 });
      assert.deepStrictEqual(calendarMonth('2026-12-31', new Date()), { year: 2026, month: 11 });
    });
  });

  it('開始日が無ければ今月を開く', () => {
    var now = new Date(2026, 1, 15);
    ['', null, undefined].forEach((v) => assert.deepStrictEqual(calendarMonth(v, now), { year: 2026, month: 1 }));
  });
});
