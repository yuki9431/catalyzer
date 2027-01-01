import { describe, it } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { judge, matchesAny, PROTECTED } from './auto-merge-judge.js';

var DIR = path.dirname(new URL(import.meta.url).pathname);
var ROOT = path.join(DIR, '../..');
var REPO = 'yuki9431/catalyzer';
var BOT = { enabled_by: { login: 'some-app[bot]' } };
var HUMAN = { enabled_by: { login: 'yuki9431' } };

function file(filename, previous) {
  return { filename, previous_filename: previous };
}
// auto-merge を付ける PR を土台に、項目ごとに差し替える
function pull(over = {}, files = [file('docs/a.md')]) {
  return {
    number: 1, state: 'open', draft: false, changed_files: files.length, auto_merge: null,
    user: { login: 'yuki9431' }, labels: [],
    head: { sha: 'abc', ref: 'fix-x', repo: { full_name: REPO } }, base: { ref: 'develop', repo: { full_name: REPO } },
    ...over,
  };
}
function act(over, files = [file('docs/a.md')], changed) {
  return judge(pull(over, files), files, changed);
}

describe('auto-merge の判定', () => {
  it('条件を満たせば付け、付いていれば何もしない', () => {
    assert.strictEqual(act({}).action, 'enable');
    assert.strictEqual(act({ labels: [{ name: 'bug' }] }).action, 'enable');
    assert.strictEqual(act({ auto_merge: BOT }).action, 'none');
  });

  it('条件を外れたら付けず、機械が付けたものは外し、人が付けたものは残す', () => {
    var cases = [
      [{ draft: true }, /draft/],
      [{ base: { ref: 'main', repo: { full_name: REPO } } }, /マージ先/],
      [{ head: { sha: 'abc', ref: 'x', repo: { full_name: 'yuki9431/other' } } }, /fork/],
      [{ head: { sha: 'abc', ref: 'x', repo: null } }, /fork/],
      [{ head: { sha: 'abc', ref: 'auto/update-mslist-1-to-develop', repo: { full_name: REPO } } }, /自分でマージ/],
      [{ labels: [{ name: 'hold' }] }, /`hold`/],
      [{ labels: [{ name: 'needs-decision' }] }, /`needs-decision`/],
      [{ changed_files: 3001 }, /全件取得できない/],
    ];
    for (var [over, reason] of cases) {
      var r = act(over);
      assert.strictEqual(r.action, 'none');
      assert.match(r.reasons.join('\n'), reason);
      assert.strictEqual(act({ ...over, auto_merge: BOT }).action, 'disable');
      assert.strictEqual(act({ ...over, auto_merge: HUMAN }).action, 'none');
      assert.strictEqual(act({ ...over, auto_merge: HUMAN }, undefined, true).action, 'disable');
    }
    assert.strictEqual(act({}, []).action, 'none');
  });

  it('条件を満たしたままの push では、人が付けた分も残す', () => {
    assert.strictEqual(act({ auto_merge: HUMAN }, undefined, true).action, 'none');
  });

  it('他の人・bot の PR と、閉じた PR には触らない', () => {
    assert.strictEqual(act({ user: { login: 'renovate[bot]' }, auto_merge: BOT }, undefined, true).action, 'none');
    assert.strictEqual(act({ user: null }).action, 'none');
    assert.strictEqual(act({ state: 'closed', draft: true, auto_merge: BOT }).action, 'none');
  });

  it('手動マージに限るパスは、リネーム元も見る', () => {
    for (var p of ['infra/app/main.tf', '.github/workflows/ci.yml', '.claude/settings.json', 'CLAUDE.md', 'Makefile', 'cmd/server/main.go',
      'internal/session/crypto.go', 'internal/passkey/passkey.go', 'internal/firestore/scores.go', 'internal/scraper/login.go',
      'internal/server/server.go', 'internal/autorefresh/passphrase.go', 'internal/pipeline/pipeline.go', 'static/lib/passkey.js',
      'static/app.js', 'static/lib/request.js', 'data/jp_ipv4.csv', 'cloudbuild.yaml', 'go.mod', '.golangci.yml', 'tools/lint/eslint.config.js', 'tools/ui-check/check.js']) {
      assert.strictEqual(act({ auto_merge: BOT }, [file('docs/a.md'), file(p)]).action, 'disable', p);
    }
    var r = act({}, [file('internal/mslist/x.go', 'internal/session/crypto.go')]);
    assert.deepStrictEqual(r.reasons, ['手動マージに限るパス: `internal/session/crypto.go`']);
  });

  it('前方一致だけのパスは対象外にしない', () => {
    for (var p of ['internal/sessions.go', 'internal/scraper/classrecord.go', 'internal/pipeline/matchdata.go', 'data/ms_list.json', 'static/analysis/stats.js', 'tools/ui-check/screens.js']) {
      assert.ok(!matchesAny(p, PROTECTED), p);
    }
  });

  it('PROTECTED のパスが実在する(改名で漏れるのを防ぐ)', () => {
    var all = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).stdout.split('\n');
    PROTECTED.forEach((g) => assert.ok(all.some((p) => matchesAny(p, [g])), g));
  });
});

// 偽の gh。ファイル一覧は1件ずつのページに分け、moved なら2回目の PR 取得で head を変える
var FAKE = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const d = JSON.parse(fs.readFileSync(process.env.FAKE_DATA, 'utf8'));
const url = args.find((a) => a.startsWith('repos/'));
fs.appendFileSync(process.env.FAKE_LOG, url + '\\n');
if (d.fail && fs.readFileSync(process.env.FAKE_LOG, 'utf8').split('\\n').length - 1 <= d.fail) process.exit(1);
let out = d.pr;
if (url.includes('/files')) out = d.files.map((f) => [f]);
else if (d.moved && fs.readFileSync(process.env.FAKE_LOG, 'utf8').split('\\n').length > 3) out = { ...d.pr, head: { ...d.pr.head, sha: 'moved' } };
process.stdout.write(JSON.stringify(out));
`;

function cli(files, over, env) {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-'));
  var f = (n) => path.join(tmp, n);
  fs.writeFileSync(f('gh'), FAKE, { mode: 0o755 });
  fs.writeFileSync(f('data.json'), JSON.stringify({ pr: pull({}, files), files, ...over }));
  ['log', 'summary', 'output'].forEach((n) => fs.writeFileSync(f(n), ''));
  var r = spawnSync(process.execPath, [path.join(DIR, 'auto-merge-judge.js')], {
    env: {
      PATH: tmp + ':' + path.dirname(process.execPath) + ':' + process.env.PATH, GITHUB_REPOSITORY: REPO, PR_NUMBER: '1', RETRY_MS: '1',
      FAKE_DATA: f('data.json'), FAKE_LOG: f('log'), GITHUB_STEP_SUMMARY: f('summary'), GITHUB_OUTPUT: f('output'), ...env,
    },
    encoding: 'utf8',
  });
  var res = { code: r.status, err: r.stderr, log: fs.readFileSync(f('log'), 'utf8'), summary: fs.readFileSync(f('summary'), 'utf8'), output: fs.readFileSync(f('output'), 'utf8') };
  fs.rmSync(tmp, { recursive: true, force: true });
  return res;
}

describe('auto-merge-judge.js の実行', () => {
  it('判定と SHA を出力する', () => {
    var r = cli([file('docs/a.md'), file('docs/b.md')]);
    assert.strictEqual(r.code, 0, r.err);
    assert.strictEqual(r.output, 'action=enable\nsha=abc\n');
  });

  it('2ページ目の対象外パスも見つけ、理由を job summary に出す', () => {
    var r = cli([file('docs/a.md'), file('CLAUDE.md')]);
    assert.strictEqual(r.output, 'action=none\nsha=abc\n');
    assert.match(r.summary, /手動マージに限るパス: `CLAUDE.md`/);
  });

  it('PR の状態だけで対象外なら、ファイルの一覧を取らない', () => {
    var r = cli([file('docs/a.md')], { pr: pull({ base: { ref: 'main', repo: { full_name: REPO } } }) });
    assert.strictEqual(r.output, 'action=none\nsha=abc\n');
    assert.strictEqual(r.log, `repos/${REPO}/pulls/1\n`);
  });

  it('CHANGED=true なら、人が付けた分も外す', () => {
    var files = [file('CLAUDE.md')];
    var d = { pr: pull({ auto_merge: HUMAN }, files) };
    assert.match(cli(files, d, { CHANGED: 'true' }).output, /^action=disable$/m);
    assert.match(cli(files, d, { CHANGED: 'false' }).output, /^action=none$/m);
  });

  it('API の失敗は2回まで試し直し、続けば失敗する', () => {
    assert.strictEqual(cli([file('docs/a.md')], { fail: 2 }).output, 'action=enable\nsha=abc\n');
    var r = cli([file('docs/a.md')], { fail: 3 });
    assert.notStrictEqual(r.code, 0);
    assert.strictEqual(r.output, '');
  });

  it('判定中に push されたら失敗し、何も出力しない', () => {
    var r = cli([file('docs/a.md')], { moved: true });
    assert.notStrictEqual(r.code, 0);
    assert.strictEqual(r.output, '');
  });
});

describe('auto-merge.yml', () => {
  var src = fs.readFileSync(path.join(ROOT, '.github/workflows/auto-merge.yml'), 'utf8');

  it('特権で動くので、checkout は develop だけにする', () => {
    assert.strictEqual(src.match(/uses: actions\/checkout@/g).length, 1);
    assert.match(src, /ref: develop\n/);
    assert.ok(!/head\.(sha|ref)|head_ref|refs\/pull|pr checkout/.test(src));
  });

  it('push とマージ先の変更を CHANGED で渡す', () => {
    assert.match(src, /CHANGED: \$\{\{ github\.event\.action == 'synchronize' \|\| github\.event\.changes\.base != null \}\}/);
  });

  it('判定した SHA にだけ付け、失敗を握り潰さず、判定を1本ずつ全部動かす', () => {
    assert.match(src, /--auto --merge --match-head-commit "\$SHA"/);
    assert.ok(!/continue-on-error|\|\| true/.test(src));
    assert.match(src, /cancel-in-progress: false\n {6}queue: max\n/);
  });

  it('マージ先やパスで絞らない(絞ると、変更後に auto-merge が外れない)', () => {
    assert.ok(!/^ {4}(branches|paths)(-ignore)?:/m.test(src));
  });
});
