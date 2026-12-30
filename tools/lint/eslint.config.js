// 未定義の識別子(import 漏れ・打ち間違い)だけを検査する。書式や好みの規則は足さない(#680)
function names(s) { return Object.fromEntries(s.split(' ').map(function (n) { return [n, 'readonly']; })); }
var COMMON = 'console fetch URL URLSearchParams setTimeout clearTimeout setInterval clearInterval queueMicrotask TextEncoder crypto';
// 使うものだけを足す。event や name など、打ち間違いを隠す window のプロパティは入れない
var BROWSER = COMMON + ' window document navigator location history performance localStorage sessionStorage indexedDB IDBKeyRange getComputedStyle'
  + ' requestAnimationFrame cancelAnimationFrame matchMedia AbortController Blob Event Image MutationObserver ResizeObserver IntersectionObserver';
var NODE = COMMON + ' process Buffer setImmediate';

function group(files, sourceType, globals) {
  return { files: files, languageOptions: { sourceType: sourceType, globals: names(globals) }, rules: { 'no-undef': ['error', { typeof: false }] } };
}

export default [
  { ignores: ['static/*.min.js', 'static/htm-preact-standalone.js', '**/node_modules/**', '.claude/worktrees/**', 'tmp/**'] },
  // どのグループにも入らない場所の JS も、黙って通さない
  { files: ['**/*.{js,mjs,cjs}'], rules: { 'no-undef': 'error' } },
  { linterOptions: { reportUnusedDisableDirectives: 'off' } },
  group(['static/**/*.js', 'tools/ui-check/preview/**/*.js'], 'module', BROWSER + ' Chart'),
  group(['static/theme-init.js'], 'script', BROWSER),
  group(['static/__tests__/**/*.js', 'tools/ui-check/*.js', 'tools/lint/*.js', '.github/scripts/*.js'], 'module', NODE),
  // 中身はブラウザに注入して動かす
  group(['tools/ui-check/page-determinism.js'], 'module', BROWSER),
];
