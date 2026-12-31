// CI で画面を何台かに分けるための純粋関数。spec は「何台目/全部で何台」(例: 2/4)。空なら全部
export function shardOf(list, spec) {
  if (!spec) return list;
  var m = /^(\d+)\/(\d+)$/.exec(spec), n = m ? Number(m[1]) : 0, total = m ? Number(m[2]) : 0;
  if (n < 1 || n > total) throw new Error('UI_CHECK_SHARD は「1/4」の形で書く: ' + spec);
  return list.filter(function (_, i) { return i % total === n - 1; });
}
