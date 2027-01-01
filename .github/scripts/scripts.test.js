import { describe, it, before } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

var DIR = path.dirname(new URL(import.meta.url).pathname);
var SECRET = 'leak-project-123';

// 偽の tofu。PR の身元は refresh できず lock も取れないので、両方を外さない plan は失敗させる
var FAKE = `#!/usr/bin/env bash
printf '%s\n' "$*" >"$FAKE_ARGS"
[[ " $* " == *" -refresh=false "* && " $* " == *" -lock=false "* ]] || exit 97
printf '%s' "$FAKE_OUT"
printf '%s' "$FAKE_STDERR" >&2
exit "\${FAKE_EXIT:-0}"
`;

function run(env) {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-'));
  fs.writeFileSync(path.join(tmp, 'tofu'), FAKE, { mode: 0o755 });
  var out = path.join(tmp, 'out.txt');
  var argsFile = path.join(tmp, 'args.txt');
  var r = spawnSync(path.join(DIR, 'tofu-plan-summary.sh'), ['app (stg)', 'infra/app', '-var-file=stg.tfvars'], {
    env: { ...process.env, PATH: tmp + ':' + process.env.PATH, PLAN_OUT: out, FAKE_ARGS: argsFile, ...env },
    encoding: 'utf8',
  });
  var comment = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
  var args = fs.existsSync(argsFile) ? fs.readFileSync(argsFile, 'utf8') : '';
  fs.rmSync(tmp, { recursive: true, force: true });
  return { code: r.status, log: r.stdout + r.stderr, comment, args };
}

function lines(...objs) {
  return objs.map((o) => JSON.stringify(o)).join('\n') + '\n';
}
var VERSION = { type: 'version', '@message': 'OpenTofu 1.13.9' };
function change(action, addr) {
  return { type: 'planned_change', '@message': `${addr}: ${SECRET}`, change: { action, resource: { addr } } };
}
function diag(severity, summary) {
  return { type: 'diagnostic', diagnostic: { severity, summary, detail: SECRET } };
}

describe('tofu-plan-summary.sh', () => {
  before(() => {
    if (spawnSync('jq', ['--version']).status !== 0) throw new Error('jq が必要');
  });

  it('変更の件数とアドレスだけをコメントに書く', () => {
    var r = run({
      FAKE_OUT: lines(VERSION, change('update', 'google_cloud_run_v2_service.app'), change('create', 'google_project_iam_member.sa["gha-pr x"]'), diag('warning', 'w')),
      FAKE_EXIT: '2',
    });
    assert.strictEqual(r.code, 0);
    assert.match(r.comment, /create: 1 \/ update: 1/);
    assert.match(r.comment, /- update `google_cloud_run_v2_service.app`/);
    assert.match(r.comment, /- create `google_project_iam_member.sa\["gha-pr x"\]`/);
    assert.match(r.log, /\[warning\] w/);
    assert.ok(!r.comment.includes(SECRET));
    assert.ok(!r.log.includes(SECRET));
  });

  it('変更が無ければ変更なしと書く', () => {
    var r = run({ FAKE_OUT: lines(VERSION, { type: 'change_summary', changes: { add: 0 } }) });
    assert.strictEqual(r.code, 0);
    assert.match(r.comment, /### app \(stg\)\n変更なし/);
  });

  it('refresh も lock もせず、渡した引数を plan に足す', () => {
    var r = run({ FAKE_OUT: lines(VERSION) });
    assert.strictEqual(r.code, 0);
    assert.match(r.args, /^-chdir=infra\/app plan -json .*-lock=false -refresh=false -detailed-exitcode -var-file=stg\.tfvars$/m);
  });

  it('plan が失敗したら非ゼロで終わり、コメントには失敗とだけ書く', () => {
    var r = run({ FAKE_OUT: lines(VERSION, diag('error', 'boom')), FAKE_EXIT: '1' });
    assert.strictEqual(r.code, 1);
    assert.match(r.comment, /plan 失敗/);
    assert.match(r.log, /\[error\] boom/);
  });

  it('JSON として読めない出力は中身をログに出さず失敗にする', () => {
    var r = run({ FAKE_OUT: 'warning: ' + SECRET + '\n' + lines(VERSION) });
    assert.notStrictEqual(r.code, 0);
    assert.match(r.comment, /出力を解析できない/);
    assert.ok(!r.log.includes(SECRET));
  });

  it('失敗かつ JSON でない出力は tofu の終了コードを返す', () => {
    var r = run({ FAKE_OUT: 'panic ' + SECRET, FAKE_EXIT: '3' });
    assert.strictEqual(r.code, 3);
    assert.match(r.comment, /出力を解析できない/);
    assert.ok(!r.log.includes(SECRET));
  });

  it('JSON の形が想定外でも中身を出さず失敗にする', () => {
    for (var bad of [[SECRET], { type: 'planned_change', change: { action: 'update', resource: {} } }, { type: 1 }, { type: 'diagnostic', diagnostic: SECRET }]) {
      var r = run({ FAKE_OUT: lines(VERSION, bad) });
      assert.notStrictEqual(r.code, 0);
      assert.match(r.comment, /出力を解析できない/);
      assert.ok(!r.log.includes(SECRET));
    }
  });

  it('出力が空でも成功にしない', () => {
    var r = run({ FAKE_OUT: '' });
    assert.notStrictEqual(r.code, 0);
    assert.match(r.comment, /出力を解析できない/);
  });
});

describe('redact-gcp-errors.sh', () => {
  var ID = 'AVzH-3z_leakedLEAKED0123==';
  var URL_ = 'https://console.cloud.google.com/iam-admin/troubleshooter;permissions=run.services.get;resource=x;errorId=' + ID;

  it('エラー ID とそれを含む URL を伏せ、権限名は残す', () => {
    var input = [
      `Error 403: Permission 'run.services.get' denied on resource (or it may not exist).`,
      `Troubleshooter: ${URL_}`,
      `  "error_info_id": "${ID}",`,
      `{\"m\":\"{\\\"error_info_id\\\": \\\"${ID}\\\"}\"}`,
      `errorId=${ID}`,
      `error_info_id: '${ID}'`,
      'https://cloud.google.com/run/docs/troubleshooting#container-failed-to-start',
      'https://example.com/docs はそのまま',
    ].join('\n') + '\n';
    var r = spawnSync(path.join(DIR, 'redact-gcp-errors.sh'), [], { input, encoding: 'utf8' });
    assert.strictEqual(r.status, 0);
    assert.ok(!r.stdout.includes('leaked'), r.stdout);
    assert.match(r.stdout, /Permission 'run\.services\.get' denied/);
    assert.match(r.stdout, /https:\/\/example\.com\/docs はそのまま/);
    assert.match(r.stdout, /docs\/troubleshooting#container-failed-to-start/);
    assert.strictEqual(r.stdout.split('\n').length, input.split('\n').length);
  });

  it('tofu の plan の diagnostics にも効く', () => {
    var r = run({ FAKE_OUT: lines(VERSION, diag('error', `Permission 'storage.buckets.get' denied ${URL_}`)), FAKE_EXIT: '1' });
    assert.strictEqual(r.code, 1);
    assert.match(r.log, /\[error\] Permission 'storage\.buckets\.get' denied/);
    assert.ok(!r.log.includes('leaked'));
  });

  it('tofu の plan の stderr にも効き、失敗を隠さない', () => {
    var r = run({ FAKE_OUT: lines(VERSION), FAKE_STDERR: 'Error 403: denied error_info_id: "leaked=="\n', FAKE_EXIT: '1' });
    assert.strictEqual(r.code, 1);
    assert.match(r.log, /Error 403: denied/);
    assert.ok(!r.log.includes('leaked'));
  });

  it('tofu を直接呼ぶワークフローは init・apply の出力を必ず通し、失敗を隠さない', () => {
    for (var f of ['infra-ci.yml', 'deploy.yml']) {
      var src = fs.readFileSync(path.join(DIR, '..', 'workflows', f), 'utf8').replace(/ \\\n\s*/g, ' ');
      var calls = src.split('\n').filter((l) => /^\s*tofu -chdir/.test(l));
      assert.ok(calls.length > 0, f);
      calls.forEach((l) => assert.match(l, /2>&1 \| \.github\/scripts\/redact-gcp-errors\.sh$/, f));
      src.split(/^ {6}- /m).filter((step) => step.includes('redact-gcp-errors')).forEach((step) => assert.match(step, /set -o pipefail/, f));
    }
  });
});

describe('mask-gcp-ids.sh', () => {
  function mask(env) {
    return spawnSync(path.join(DIR, 'mask-gcp-ids.sh'), [], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  }
  var OK = { SA: 'gha@my-proj-1.iam.gserviceaccount.com', WIF_PROVIDER: 'projects/123456/locations/global/workloadIdentityPools/p/providers/q' };

  it('プロジェクト ID と番号をマスクに登録する', () => {
    var r = mask(OK);
    assert.strictEqual(r.status, 0);
    assert.strictEqual(r.stdout, '::add-mask::my-proj-1\n::add-mask::123456\n');
  });

  it('サービスアカウントの形式が想定外なら失敗する', () => {
    for (var sa of ['broken', 'gha@my-proj-1.example.com', 'gha@x\nleaked-proj.iam.gserviceaccount.com']) {
      var r = mask({ ...OK, SA: sa });
      assert.strictEqual(r.status, 1, sa);
      assert.ok(!r.stdout.includes('add-mask'), sa);
    }
  });

  it('WIF provider から番号を取り出せなければ失敗する', () => {
    for (var wp of ['pools/p', 'projects/1/x', 'projects/123456/x\n987654']) {
      var r = mask({ ...OK, WIF_PROVIDER: wp });
      assert.strictEqual(r.status, 1, wp);
      assert.ok(!r.stdout.includes('add-mask'), wp);
      assert.ok(!r.stdout.includes('987654'), wp);
    }
  });

  it('未設定なら形式エラーと区別して知らせる', () => {
    var r = mask({ ...OK, SA: '' });
    assert.strictEqual(r.status, 1);
    assert.match(r.stdout, /未設定/);
  });
});

function git(cwd, ...args) {
  var r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(args.join(' ') + ': ' + r.stdout + r.stderr);
  return r.stdout.trim();
}
function write(root, files) {
  for (var [f, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), body);
  }
}
function tmpRepo(files) {
  var root = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-'));
  git(root, 'init', '-q', '-b', 'main');
  write(root, files);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  return root;
}

describe('image-tag.sh', () => {
  var SRC = { Dockerfile: 'FROM a AS b\nCOPY go.mod go.sum ./\nCOPY src/ src/\nCOPY --from=b /x .\n', 'go.mod': 'm', 'go.sum': 's', 'src/a.go': '1', 'README.md': 'r' };
  var RUNNING = '0123456789abcdef';
  function state(image) {
    return JSON.stringify({ values: { root_module: { resources: [
      { type: 'google_dns_record_set', values: { name: SECRET } },
      { type: 'google_cloud_run_v2_service', values: { template: [{ containers: [{ image }] }] } },
    ] } } });
  }
  // later: 後に積むコミットごとの変更(関数なら履歴を直接作る)
  function tag(files, args, fake = {}, later = []) {
    var root = tmpRepo(files);
    later.forEach((over) => { if (typeof over === 'function') return over(root); write(root, over); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'next'); });
    var bin = fs.mkdtempSync(path.join(os.tmpdir(), 'bin-'));
    fs.writeFileSync(path.join(bin, 'gcloud'), '#!/usr/bin/env bash\necho "$*" >>"$FAKE_GCLOUD_ARGS"\n[ -n "$FAKE_ONLY" ] && [[ "$*" == *":$FAKE_ONLY" ]] && exit 0\nprintf "%s" "$FAKE_ERR" >&2\nexit "${FAKE_CODE:-0}"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'tofu'), '#!/usr/bin/env bash\n[ "$TF_VAR_env $*" = "stg -chdir=infra/app show -json" ] || exit 97\n[ -n "$FAKE_TOFU_ERR" ] && { echo "$FAKE_TOFU_ERR" >&2; exit 1; }\nprintf "%s" "$FAKE_STATE"\n', { mode: 0o755 });
    var log = path.join(bin, 'args');
    var r = spawnSync(path.join(DIR, 'image-tag.sh'), args, {
      cwd: root, encoding: 'utf8',
      env: { ...process.env, PATH: bin + ':' + process.env.PATH, TF_VAR_image_uri: 'reg/img', FAKE_GCLOUD_ARGS: log, FAKE_STATE: state('reg:5000/img:' + RUNNING), ...fake },
    });
    var gcloud = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
    return { code: r.status, out: r.stdout.trim(), err: r.stderr, gcloud };
  }

  it('key は COPY するソースと Dockerfile・.dockerignore だけで変わる', () => {
    var base = tag(SRC, ['key']).out;
    assert.match(base, /^[0-9a-f]{16}$/);
    assert.strictEqual(tag({ ...SRC, 'README.md': 'x' }, ['key']).out, base);
    for (var over of [{ 'src/a.go': '2' }, { 'go.sum': 'x' }, { Dockerfile: SRC.Dockerfile + '#\n' }, { '.dockerignore': 'x' }]) {
      assert.notStrictEqual(tag({ ...SRC, ...over }, ['key']).out, base, Object.keys(over)[0]);
    }
  });

  it('COPY するソースが git に無ければ失敗する', () => {
    var r = tag({ ...SRC, Dockerfile: SRC.Dockerfile + 'COPY none/ none/\n' }, ['key']);
    assert.strictEqual(r.code, 1);
    assert.strictEqual(r.out, '');
    assert.match(r.err, /'none\/' が git に存在しない/);
  });

  it('resolve は先端のイメージがあればそのタグを返す', () => {
    var key = tag(SRC, ['key']).out;
    var r = tag(SRC, ['resolve', 'stg']);
    assert.strictEqual(r.out, key);
    assert.match(r.gcloud, new RegExp('describe reg/img:' + key + '$', 'm'));
  });

  it('resolve はイメージが未ビルドなら稼働中のタグを保つ', () => {
    var r = tag(SRC, ['resolve', 'stg'], { FAKE_CODE: '1', FAKE_ERR: 'ERROR: (gcloud) Image not found.' });
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.out, RUNNING);
    assert.match(r.err, /::warning::/);
  });

  it('resolve は未ビルドの先端を飛ばし、イメージがある直近のソースのタグを返す', () => {
    var built = tag({ ...SRC, 'src/a.go': '22' }, ['key']).out;
    var r = tag(SRC, ['resolve', 'stg'], { FAKE_ONLY: built, FAKE_CODE: '1', FAKE_ERR: 'Image not found.' },
      [{ 'src/a.go': '22' }, { 'src/a.go': '333' }, { 'README.md': 'x' }]);
    assert.strictEqual(r.out, built);
    assert.strictEqual(r.gcloud.trim().split('\n').length, 2);
  });

  it('resolve は PR ブランチの途中のコミットを見ない', () => {
    var mid = tag({ ...SRC, 'src/a.go': '22' }, ['key']).out;
    var merge = (root) => {
      git(root, 'checkout', '-qb', 'pr');
      for (var body of ['22', '333']) { write(root, { 'src/a.go': body }); git(root, 'commit', '-qam', body); }
      git(root, 'checkout', '-q', 'main');
      git(root, 'merge', '-q', '--no-ff', '--no-edit', 'pr');
    };
    var r = tag(SRC, ['resolve', 'stg'], { FAKE_ONLY: mid, FAKE_CODE: '1', FAKE_ERR: 'Image not found.' }, [merge]);
    assert.strictEqual(r.out, RUNNING);
  });

  it('gcloud と tofu の失敗のエラー ID を伏せる(#614)', () => {
    var err = 'Error 403: denied error_info_id: "AVzLEAKED=="';
    [['resolve', { FAKE_CODE: '1', FAKE_ERR: err }], ['deployed', { FAKE_TOFU_ERR: err }]].forEach(([cmd, fake]) => {
      var r = tag(SRC, [cmd, 'stg'], fake);
      assert.strictEqual(r.code, 1, cmd);
      assert.match(r.err, /Error 403: denied/, cmd);
      assert.ok(!r.err.includes('LEAKED'), r.err);
    });
  });

  it('Dockerfile が無ければ失敗する', () => {
    var { Dockerfile, ...rest } = SRC;
    for (var args of [['key'], ['resolve', 'stg']]) {
      var r = tag(rest, args);
      assert.strictEqual(r.code, 1);
      assert.strictEqual(r.out, '');
    }
  });

  it('resolve は権限不足などの失敗を未ビルドとみなさない', () => {
    var r = tag(SRC, ['resolve', 'stg'], { FAKE_CODE: '1', FAKE_ERR: 'PERMISSION_DENIED' });
    assert.strictEqual(r.code, 1);
    assert.strictEqual(r.out, '');
  });

  it('deployed は state を読めない・形式が想定外なら失敗し、中身を出さない', () => {
    assert.strictEqual(tag(SRC, ['deployed', 'stg']).out, RUNNING);
    for (var bad of ['', '{}', SECRET, state('reg/img:latest')]) {
      var r = tag(SRC, ['deployed', 'stg'], { FAKE_STATE: bad });
      assert.strictEqual(r.code, 1, bad);
      assert.strictEqual(r.out, '');
      assert.ok(!r.err.includes(SECRET));
    }
  });
});

describe('no-deploy-label.sh', () => {
  // 偽の gh。URL ごとに FAKE_* の値を返し、FAIL に一致する URL は失敗させる
  function label(env) {
    var bin = fs.mkdtempSync(path.join(os.tmpdir(), 'bin-'));
    fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env bash
[ -n "\${FAIL:-}" ] && [[ $2 == $FAIL ]] && exit 1
case $2 in
  repos/o/r/commits/abc) printf '%s\n' "$SUBJECT" ;;
  repos/o/r/commits/abc/pulls) printf '%s' "\${PULL:-}" ;;
  repos/o/r/issues/*/labels) [ "$2" = "repos/o/r/issues/$LABELED/labels" ] && printf 'bug\nno-deploy\n'; exit 0 ;;
  *) exit 97 ;;
esac
`, { mode: 0o755 });
    var r = spawnSync(path.join(DIR, 'no-deploy-label.sh'), ['o/r', 'abc'], {
      env: { ...process.env, PATH: bin + ':' + process.env.PATH, LABELED: '529', ...env }, encoding: 'utf8',
    });
    fs.rmSync(bin, { recursive: true, force: true });
    return { code: r.status, out: r.stdout.trim(), err: r.stderr };
  }

  it('マージ・squash・API の順に PR 番号を引き、その PR のラベルで判定する', () => {
    assert.strictEqual(label({ SUBJECT: 'Merge pull request #529 from o/fix (#520)' }).out, 'no-deploy=true');
    assert.strictEqual(label({ SUBJECT: '#520 の直し(#520) (#529)' }).out, 'no-deploy=true');
    assert.strictEqual(label({ SUBJECT: 'fix: (#520) を直す', PULL: '529' }).out, 'no-deploy=true');
    assert.strictEqual(label({ SUBJECT: 'Merge pull request #530 from o/fix' }).out, 'no-deploy=false');
    assert.strictEqual(label({ SUBJECT: '直接の push' }).out, 'no-deploy=false');
  });

  it('API が失敗したら判定を出さず、エラーを見せて止める', () => {
    for (var fail of ['*/commits/abc', '*/pulls', '*/labels']) {
      var r = label({ SUBJECT: fail === '*/pulls' ? 'x' : 'Merge pull request #529 from o/fix', FAIL: fail });
      assert.strictEqual(r.code, 1, fail);
      assert.strictEqual(r.out, '', fail);
      assert.match(r.err, /^::error::/, fail);
    }
  });
});

describe('changed.sh', () => {
  function changed(edit, ...args) {
    var root = tmpRepo({ 'static/a.js': '1', 'static/keep.js': 'keep', 'docs/a.md': '1' });
    git(root, 'checkout', '-qb', 'pr');
    edit(root);
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'pr');
    git(root, 'checkout', '-q', 'main');
    write(root, { 'static/base.js': 'base だけの変更' });
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'base moved');
    git(root, 'merge', '-q', '--no-ff', '--no-edit', 'pr');
    var r = spawnSync(path.join(DIR, 'changed.sh'), args, { cwd: root, encoding: 'utf8' });
    fs.rmSync(root, { recursive: true, force: true });
    return r.stdout.trim();
  }

  it('PR の変更・削除・外への移動を検出し、マージ先だけの変更は数えない', () => {
    assert.strictEqual(changed((r) => write(r, { 'static/a.js': '2' }), 'static'), 'value=true');
    assert.strictEqual(changed((r) => fs.rmSync(path.join(r, 'static/a.js')), 'static'), 'value=true');
    assert.strictEqual(changed((r) => git(r, 'mv', 'static/a.js', 'docs/a.js'), 'static'), 'value=true');
    assert.strictEqual(changed((r) => write(r, { 'docs/a.md': '2' }), 'static', 'tools'), 'value=false');
  });

  it('親コミットが無ければ成功にしない', () => {
    var root = tmpRepo({ a: '1' });
    var r = spawnSync(path.join(DIR, 'changed.sh'), ['a'], { cwd: root, encoding: 'utf8' });
    fs.rmSync(root, { recursive: true, force: true });
    assert.notStrictEqual(r.status, 0);
    assert.strictEqual(r.stdout, '');
  });
});

describe('必須チェックのジョブ', () => {
  var dir = path.join(DIR, '..', 'workflows');
  function jobs(f) {
    var body = fs.readFileSync(path.join(dir, f), 'utf8').split(/^jobs:\n/m)[1];
    return Array.from(body.matchAll(/^ {2}([\w-]+):$/gm), (m) => m[1]);
  }
  var REQUIRED = {
    'ci.yml': ['build', 'lint-go', 'test-js', 'claude-md-size'], 'ui-check.yml': ['check'], 'infra-ci.yml': ['plan'], 'auto-merge.yml': ['auto-merge'],
  };

  it('全 PR で動き、ジョブ単位で飛ばさない(skipped は成功扱いになる)', () => {
    for (var [f, names] of Object.entries(REQUIRED)) {
      var src = fs.readFileSync(path.join(dir, f), 'utf8');
      assert.ok(!/^ {4}paths(-ignore)?:/m.test(src), f);
      for (var name of names) {
        var job = src.split(new RegExp('^ {2}' + name + ':\\n', 'm'))[1].split(/^ {2}\S/m)[0];
        // needs を使うジョブは always() で必ず動かし、前のジョブの成功を自分で確かめる
        var needs = /^ {4}needs: ([\w-]+)$/m.exec(job);
        assert.strictEqual(!!needs, /^ {4}needs:/m.test(job), f + ' ' + name + ': needs は1つだけ');
        if (needs) {
          assert.match(job, /^ {4}if: \$\{\{ always\(\) \}\}$/m, f + ' ' + name);
          var last = job.trimEnd().split(/^ {6}- /m).pop().trim();
          assert.strictEqual(last, 'name: Require all screens\n        env:\n          RESULT: ${{ needs.' + needs[1] + '.result }}\n        run: test "$RESULT" = success');
          var before = src.split(new RegExp('^ {2}' + needs[1] + ':\\n', 'm'))[1].split(/^ {2}\S/m)[0];
          assert.ok(!/continue-on-error/.test(before), f + ' ' + needs[1]);
          assert.ok(!/^ {4}continue-on-error/m.test(job), f + ' ' + name);
        } else assert.ok(!/^ {4}if:/m.test(job), f + ' ' + name);
      }
    }
  });

  it('他のワークフローのジョブ名と重ならない', () => {
    var required = Object.values(REQUIRED).flat();
    var all = fs.readdirSync(dir).flatMap(jobs);
    required.forEach((name) => assert.strictEqual(all.filter((n) => n === name).length, 1, name));
  });
});
