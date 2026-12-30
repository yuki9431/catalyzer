// 全画面の層とブラウザの履歴を揃える。履歴の state に層の深さを持たせ、戻る操作で深さが減ったら最上位から閉じる(#508)
var KEY = 'layerDepth';

// env: { history, onPop(fn), defer(fn), onGesture(fn) }。onGesture は次にタップかキーを押したとき1回だけ fn を呼ぶ
export function createLayerHistory(env) {
  var closers = [];
  var moving = false, scheduled = false, waiting = false;

  function depth() { var s = env.history.state; return (s && s[KEY]) || 0; }

  // 続けて起きた開閉は、まとめて1回で履歴へ反映する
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
    // false を返した層は閉じずに確認を出している。その下の層も閉じない
    var stayed = closers.slice(depth()).reverse().some(function (c) { return c() === false; });
    if (stayed) {
      // 操作を伴わずに積んだ履歴は、ブラウザの戻るボタンに飛ばされる。次の操作を待って積み直す
      if (!waiting) { waiting = true; env.onGesture(function () { waiting = false; sync(); }); }
      return;
    }
    // 進む操作で来た、層の無い履歴からは戻る
    schedule();
  }

  env.onPop(onPop);
  // 層を開いたまま再読み込みすると、層の無い履歴に乗った状態で始まる
  if (depth() > 0) schedule();

  // 層を開いたら呼ぶ。close は閉じないとき false を返す。戻り値は層を閉じたときに呼ぶ関数
  return function open(close) {
    function closer() { return close(); }
    closers.push(closer);
    schedule();
    return function () {
      var i = closers.indexOf(closer);
      if (i >= 0) closers.splice(i, 1);
      schedule();
    };
  };
}
