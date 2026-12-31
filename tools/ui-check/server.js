import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fx from './fixture.js';

var HERE = path.dirname(fileURLToPath(import.meta.url));
var STATIC = path.resolve(HERE, '../../static');
var TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};

function send(res, code, type, body) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}
function json(res, code, obj) { send(res, code, 'application/json; charset=utf-8', JSON.stringify(obj)); }

function serveFile(res, root, rel) {
  var file = path.resolve(root, '.' + path.sep + rel);
  if (rel.split('/').includes('..') || (file !== root && !file.startsWith(root + path.sep))) return send(res, 404, 'text/plain', 'not found');
  fs.readFile(file, function (err, buf) {
    if (err) return send(res, 404, 'text/plain', 'not found');
    send(res, 200, TYPES[path.extname(file)] || 'application/octet-stream', buf);
  });
}

// 自動更新のモック。GET は常に「無効・合言葉あり」、POST は合言葉 preview-pass だけ成功する(状態を持たないので画面間で干渉しない)
var AUTO_REFRESH_PASSPHRASE = 'preview-pass';
var AUTO_REFRESH_OFF = { available: true, passphrase_required: true, enabled: false, status: 'off' };

// 分析のモック。username でジョブ id を選び、id で status/result を返す(preview-prelim-error だけ status の回数で速報→失敗に進む)
var JOB_BY_USER = { 'prelim@example.com': 'preview-prelim', 'partial@example.com': 'preview-partial', 'error@example.com': 'preview-error', 'prelim-error@example.com': 'preview-prelim-error', 'busy@example.com': 'preview-busy', 'lost@example.com': 'preview-lost' };
var JOB_STATUS = {
  'preview-job': { status: 'scraping', progress: 37, progress_total: 120 },
  'preview-prelim': { status: 'scraping', progress: 37, progress_total: 120, logged_in: true, has_preliminary_report: true, preliminary_version: 1 },
  'preview-partial': { status: 'done' },
  'preview-error': { status: 'error', error: '戦績を取り込めませんでした。時間をおいて再度お試しいただき、解決しない場合は開発者までお問い合わせください。' },
  'preview-busy': { status: 'error', busy: true, error: '最新の試合を取り込み中です。数分待ってから再度お試しください。' },
};
var RESULT_FLAG = { 'preview-prelim': 'preliminary', 'preview-partial': 'partial', 'preview-prelim-error': 'preliminary' };

// メモのモック。状態は持たない。Cookie があれば fixture、無ければ空(どちらも 200。401 だと session-expired 画面の console エラーで落ちる)
var NOTES_LIMITS = { text_max: 500, count_max: 2000, pinned_max: 3, enemies_max: 5 };
var NOTE_FIXED_AT = '2026-06-16T00:00:00Z';

function readJson(req, cb) {
  var chunks = [];
  req.on('data', function (c) { chunks.push(c); });
  req.on('end', function () {
    var body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch (e) {}
    cb(body);
  });
}

export function createServer() {
  var matches = fx.generateMatches();
  var prelimErrorPolls = 0;
  return http.createServer(function (req, res) {
    var url = new URL(req.url, 'http://localhost');
    var p;
    try { p = decodeURIComponent(url.pathname); } catch (e) { return send(res, 400, 'text/plain', 'bad request'); }
    if (p.includes('\0')) return send(res, 404, 'text/plain', 'not found');
    var get = req.method === 'GET';
    // /passkey のモックを使える状態にして入口へ戻す(ログイン画面の同意欄を撮る用)
    if (get && p === '/__preview/passkey-login') {
      res.writeHead(302, { 'Set-Cookie': 'preview_passkey=available; Path=/', Location: '/' });
      return res.end();
    }
    if (p.startsWith('/__preview/')) {
      var rel = p.slice('/__preview/'.length) || 'index.html';
      var svg = /^ms\/(\d+)\.svg$/.exec(rel);
      if (svg) return send(res, 200, 'image/svg+xml', fx.msSvg(Number(svg[1])));
      if (rel === 'fixture.js') return serveFile(res, HERE, 'fixture.js');
      return serveFile(res, path.join(HERE, 'preview'), rel);
    }
    if (get && p === '/ms-list') return json(res, 200, fx.msList());
    if (get && p === '/national-ms-stats') return json(res, 200, fx.nationalStats());
    if (get && p === '/schema-version') return json(res, 200, { schema_version: fx.SCHEMA_VERSION });
    if (get && p === '/matches') {
      // after 付き(自動更新の差分取り込み)は、check.js の resume が Cookie を付けた後だけ新しい試合を返す
      var after = url.searchParams.get('after');
      if (after) {
        var isNew = /(?:^|;\s*)preview_imported=1(?:;|$)/.test(req.headers.cookie || '');
        var diff = matches.concat(isNew ? fx.importedMatches() : []).filter(function (m) { return m.date > after; });
        return json(res, 200, { user_key: fx.USER_KEY, matches: diff, total: diff.length, schema_version: fx.SCHEMA_VERSION });
      }
      return json(res, 200, { user_key: fx.USER_KEY, matches: matches, total: matches.length, schema_version: fx.SCHEMA_VERSION });
    }
    // Cookie で公式サイトから取得中の状態にする(?refreshing=1)
    var refreshing = /(?:^|;\s*)preview_refreshing=1(?:;|$)/.test(req.headers.cookie || '');
    if (get && p === '/auto-refresh') return json(res, 200, Object.assign({}, AUTO_REFRESH_OFF, { refreshing: refreshing }));
    if (p === '/auto-refresh' && req.method === 'POST') {
      return readJson(req, function (b) {
        if (!b.enabled) return json(res, 200, AUTO_REFRESH_OFF);
        if (b.passphrase !== AUTO_REFRESH_PASSPHRASE) return json(res, 403, { error: '合言葉が違います' });
        json(res, 200, { available: true, passphrase_required: true, enabled: true, status: 'active', active_until: '2099-01-01T00:00:00Z' });
      });
    }
    if (p === '/auto-refresh/touch' && req.method === 'POST') return json(res, 200, { enabled: false, status: 'off', refreshing: refreshing });
    if (p === '/trophies') {
      if (!get) return json(res, 200, { ok: true });
      var signedIn = /(?:^|;\s*)preview_session=valid(?:;|$)/.test(req.headers.cookie || '');
      return json(res, 200, { user_key: fx.USER_KEY, trophies: signedIn ? fx.trophies() : [] });
    }
    if (p === '/notes' || p.startsWith('/notes/')) {
      var noteId = p.startsWith('/notes/') ? p.slice('/notes/'.length) : null;
      if (get && !noteId) {
        var valid = /(?:^|;\s*)preview_session=valid(?:;|$)/.test(req.headers.cookie || '');
        var pinsM = /(?:^|;\s*)preview_pins=(\d+)(?:;|$)/.exec(req.headers.cookie || '');
        return json(res, 200, { user_key: fx.USER_KEY, notes: valid ? fx.notes(pinsM ? Number(pinsM[1]) : undefined) : [], limits: NOTES_LIMITS });
      }
      if (req.method === 'DELETE' && noteId) return json(res, 200, { ok: true });
      if ((req.method === 'POST' && !noteId) || (req.method === 'PUT' && noteId)) {
        return readJson(req, function (b) {
          if (String(b.text || '').includes('保存エラー')) return json(res, 500, { error: 'メモを保存できませんでした' });
          var note = Object.assign({ enemies: [], pinned: false }, b, { id: noteId || 'preview-note-new', created_at: NOTE_FIXED_AT, updated_at: NOTE_FIXED_AT });
          json(res, noteId ? 200 : 201, { note: note });
        });
      }
      return send(res, 405, 'text/plain', 'method not allowed');
    }
    if (get && p === '/passkey') {
      var pk = /(?:^|;\s*)preview_passkey=(available|registered)(?:;|$)/.exec(req.headers.cookie || '');
      return json(res, 200, { available: !!pk, registered: !!pk && pk[1] === 'registered' });
    }
    if (p === '/passkey' && req.method === 'DELETE') {
      // 解除後の再表示で登録済みに戻らないよう、モックの状態も未登録にする
      res.setHeader('Set-Cookie', 'preview_passkey=available; Path=/');
      return json(res, 200, { registered: false, result: 'local_only' });
    }
    if (get && p === '/tag-partners') return json(res, 200, { user_key: fx.USER_KEY, tag_partners: fx.tagPartners() });
    if (get && p === '/session') return json(res, 200, { valid: /(?:^|;\s*)preview_session=valid(?:;|$)/.test(req.headers.cookie || '') });
    if (p === '/session' && req.method === 'DELETE') return json(res, 200, {});
    if (p === '/analyze' && req.method === 'POST') {
      return readJson(req, function (b) {
        if (b.username === 'offline@example.com') return req.socket.destroy(); // 通信の失敗
        prelimErrorPolls = 0; json(res, 202, { id: JOB_BY_USER[b.username] || 'preview-job' }); });
    }
    if (get && p === '/status/preview-prelim-error') return json(res, 200, prelimErrorPolls++ === 0 ? JOB_STATUS['preview-prelim'] : JOB_STATUS['preview-error']);
    if (get && p === '/status/preview-lost') return json(res, 404, { error: 'サーバーの再起動などで分析が中断しました。もう一度お試しください。' });
    if (get && p.startsWith('/status/')) return json(res, 200, JOB_STATUS[p.slice('/status/'.length)] || JOB_STATUS['preview-job']);
    if (p.startsWith('/cancel/') && req.method === 'POST') return json(res, 200, {});
    if (get && p.startsWith('/result/')) {
      var flag = RESULT_FLAG[p.slice('/result/'.length)];
      if (!flag) return json(res, 404, { error: 'not found' });
      var result = { user_key: fx.USER_KEY, matches: matches, schema_version: fx.SCHEMA_VERSION };
      result[flag] = true;
      return json(res, 200, result);
    }
    if (p === '/reanalyze' && req.method === 'POST') {
      // Cookie でジョブを選ぶ(?reanalyze=partial|error|busy|scraping|lost)。無ければ失効
      var re = /(?:^|;\s*)preview_reanalyze=(partial|error|busy|scraping|lost)(?:;|$)/.exec(req.headers.cookie || '');
      if (re) return json(res, 202, { id: 'preview-' + re[1] });
      return json(res, 401, { error: 'セッションが見つかりません。再度ログインしてください。' });
    }
    if (get && p === '/favicon.ico') return send(res, 204, 'image/x-icon', '');
    if (get && p === '/health') return send(res, 200, 'text/plain', 'ok');
    if (!get) return send(res, 405, 'text/plain', 'method not allowed');
    return serveFile(res, STATIC, p === '/' ? 'index.html' : p.slice(1));
  });
}

export function listen(port) {
  var server = createServer();
  return new Promise(function (resolve, reject) {
    server.once('error', reject);
    server.listen(port || 0, '127.0.0.1', function () { resolve({ server: server, port: server.address().port }); });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  listen(Number(process.env.PORT) || 8090).then(function (s) {
    console.log('ui-preview: http://127.0.0.1:' + s.port + '/__preview/');
  });
}
