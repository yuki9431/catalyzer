// PR に GitHub 標準の auto-merge を付けるか外すかを決める。マージの条件(必須チェック)は GitHub が見る
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

var BASE = 'develop';
var AUTHOR = 'yuki9431';
var HOLD_LABELS = ['hold', 'needs-decision'];

// 手動マージに限るパス。資格情報・ログアウト時の消去・必須チェックの検査本体を直接扱うファイルまでを守る
export var PROTECTED = [
  'infra/**', '.github/**', '.claude/**', '**/CLAUDE.md', '.coderabbit.yaml',
  'Dockerfile', 'cloudbuild.yaml', 'Makefile', 'renovate.json5', 'cmd/**', 'go.mod', 'go.sum',
  // 必須チェックの検査本体。画面を足すたびに触る screens.js と preview は含めない
  '.golangci.yml', 'tools/lint/**', 'tools/ui-check/check.js', 'tools/ui-check/cdp.js', 'tools/ui-check/server.js',
  'tools/ui-check/shard.js', 'tools/ui-check/page-determinism.js',
  // 認証・セッション・アクセス制限
  'internal/session/**', 'internal/passkey/**', 'internal/firestore/**', 'internal/server/**',
  'internal/autorefresh/**', 'internal/geoip/**', 'data/jp_*.csv',
  'internal/model/types*.go', 'internal/pipeline/pipeline*.go',
  'internal/scraper/login*.go', 'internal/scraper/passkey*.go', 'internal/scraper/scraper*.go', 'internal/scraper/partial403_test.go',
  // ログイン・ログアウト・パスキーの画面と、その画面で動く同梱ライブラリ
  'static/index.html', 'static/theme-init.js', 'static/app.js', 'static/components/shell.js',
  'static/lib/passkey.js', 'static/lib/userkey.js', 'static/lib/request.js', 'static/lib/db.js', 'static/lib/runlock.js',
  'static/htm-preact-standalone.js', 'static/chart.umd.min.js',
  'static/__tests__/passkey.test.js', 'static/__tests__/userkey.test.js', 'static/__tests__/user-state.test.js',
  'static/__tests__/no-credential-storage.test.js', 'static/__tests__/app-wiring.test.js',
  'static/__tests__/request.test.js', 'static/__tests__/db.test.js', 'static/__tests__/runlock.test.js', 'static/__tests__/shell.test.js',
];

function toRegExp(glob) {
  var body = glob.split(/(\*\*\/|\*\*|\*)/).map(function (t) {
    if (t === '**/') return '(?:.*/)?';
    if (t === '**') return '.*';
    if (t === '*') return '[^/]*';
    return t.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  return new RegExp('^' + body + '$', 's');
}

export function matchesAny(path, globs) {
  return globs.some(function (g) { return toRegExp(g).test(path); });
}

// 表示用。改行とバッククォートで job summary を崩させない
function code(s) {
  return '`' + String(s).replace(/[`\r\n]/g, '?') + '`';
}

// { action: 'enable' | 'disable' | 'none', reasons }。files が null なら PR の状態だけで決める
// changed は、push かマージ先の変更で起動したとき
export function judge(pr, files, changed) {
  if (pr.state !== 'open') return { action: 'none', reasons: ['PR が open ではない'] };
  if (!pr.user || pr.user.login !== AUTHOR) return { action: 'none', reasons: [`作成者が ${AUTHOR} ではない`] };

  var reasons = [];
  if (!pr.head.repo || pr.head.repo.full_name !== pr.base.repo.full_name) reasons.push('fork からの PR');
  if (pr.base.ref !== BASE) reasons.push(`マージ先が ${BASE} ではない`);
  if (pr.draft !== false) reasons.push('draft の PR');
  if (pr.head.ref.startsWith('auto/')) reasons.push('自分でマージするワークフローの PR');
  pr.labels.forEach(function (l) {
    if (HOLD_LABELS.includes(l.name)) reasons.push(`${code(l.name)} ラベルがある`);
  });
  if (files && (files.length === 0 || files.length !== pr.changed_files)) {
    reasons.push(`変更ファイルを全件取得できない(${files.length}/${pr.changed_files} 件)`);
  }
  (files || []).forEach(function (f) {
    var hit = [f.filename, f.previous_filename].find(function (p) { return p && matchesAny(p, PROTECTED); });
    if (hit) reasons.push('手動マージに限るパス: ' + code(hit));
  });

  if (!reasons.length) return { action: pr.auto_merge ? 'none' : 'enable', reasons };
  // 人が押した auto-merge は残すが、押した後に中身が変わったら見直してもらう
  var byHuman = pr.auto_merge && pr.auto_merge.enabled_by && pr.auto_merge.enabled_by.login === AUTHOR;
  return { action: pr.auto_merge && (changed || !byHuman) ? 'disable' : 'none', reasons };
}

// 一時的な失敗で必須チェックを落とさないよう、3回まで試す
function gh(args) {
  for (var i = 1; ; i++) {
    try {
      return JSON.parse(execFileSync('gh', ['api'].concat(args), { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }));
    } catch (e) {
      if (i === 3) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.RETRY_MS || 3000));
    }
  }
}

function main(env) {
  var url = `repos/${env.GITHUB_REPOSITORY}/pulls/${env.PR_NUMBER}`;
  var changed = env.CHANGED === 'true';
  var pr = gh([url]);
  var sha = pr.head.sha;
  var r = judge(pr, null, changed);
  // PR の状態だけで対象外と決まれば、ファイルの一覧は要らない
  if (!r.reasons.length) {
    var files = gh(['--paginate', '--slurp', `${url}/files?per_page=100`]).flat();
    // ラベルと head は最後に読み直す。集めている間に push されたら判定しない
    pr = gh([url]);
    if (pr.head.sha !== sha) throw new Error('判定中に head が変わった');
    r = judge(pr, files, changed);
  }

  var title = { enable: 'auto-merge を付ける', disable: 'auto-merge を外す', none: 'auto-merge は変えない' }[r.action];
  var text = `### PR #${env.PR_NUMBER}: ${title}\n\n` + r.reasons.map(function (s) { return `- ${s}\n`; }).join('');
  console.log(text);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `action=${r.action}\nsha=${sha}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main(process.env);
