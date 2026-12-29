// 全画面の層とブラウザの履歴を揃える。履歴の state に層の深さを持たせ、戻る操作で深さが減ったら最上位から閉じる(#508)
var KEY = 'layerDepth';

// env: { history, onPop(fn), defer(fn) }
export function createLayerHistory(env) {
  var closers = [];
  var moving = false, scheduled = false, listening = false;

  function depth() { var s = env.history.state; return (s && s[KEY]) || 0; }

  // 同じ描画で層が入れ替わる(閉じて開く)ことがあるので、差分をまとめて履歴へ反映する
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    env.defer(function () { scheduled = false; sync(); });
  }

  function sync() {
    if (moving) return;
    var have = depth();
    if (have > closers.length) { moving = true; env.history.go(closers.length - have); return; }
    for (var d = have + 1; d <= closers.length; d++) {
      var next = Object.assign({}, env.history.state);
      next[KEY] = d;
      env.history.pushState(next, '');
    }
  }

  function onPop() {
    // 自分で戻した分の popstate では層を閉じない。戻る間に開いた層があれば積み直す
    if (moving) { moving = false; schedule(); return; }
    closers.slice(depth()).reverse().forEach(function (c) { c(); });
  }

  // 層を開いたら呼ぶ。戻り値は層を閉じたときに呼ぶ関数
  return function open(close) {
    if (!listening) { listening = true; env.onPop(onPop); }
    function closer() { close(); }
    closers.push(closer);
    schedule();
    return function () {
      var i = closers.indexOf(closer);
      if (i >= 0) closers.splice(i, 1);
      schedule();
    };
  };
}
