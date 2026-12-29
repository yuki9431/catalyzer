// 自分の試合があった時期の全国平均勝率

var DAY = 86400000;

// starts(各週の月曜)のうち、値があって day に最も近い週の値を返す。無ければ null
function rateAt(starts, rates, day) {
  var best = null, bestGap = Infinity;
  starts.forEach(function (from, i) {
    if (rates[i] == null) return;
    var gap = Math.max(from - day, day - (from + 6 * DAY), 0);
    if (gap < bestGap) { bestGap = gap; best = rates[i]; }
  });
  return best;
}

// 機体ごとに、各試合の週の全国平均勝率を試合数で平均する。current(機体名→最新の統計)は履歴に無い機体の代わり
export function nationalAtPlay(matches, history, current) {
  var out = Object.assign({}, current);
  if (!history || !history.weeks || !history.weeks.length) return out;
  var starts = history.weeks.map(function (w) { return Date.parse(w); }), sums = {}, cache = {};
  matches.forEach(function (m) {
    var date = m.date.substring(0, 10), rates = history.win_rate[m.ms], key = date + m.ms;
    var rate = key in cache ? cache[key] : (cache[key] = rates ? rateAt(starts, rates, Date.parse(date)) : null);
    if (rate === null) return;
    var s = sums[m.ms] || (sums[m.ms] = { total: 0, n: 0 });
    s.total += rate;
    s.n++;
  });
  Object.keys(sums).forEach(function (ms) {
    out[ms] = Object.assign({}, out[ms], { win_rate: Math.round(sums[ms].total / sums[ms].n * 10) / 10 });
  });
  return out;
}
