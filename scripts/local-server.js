'use strict';
/**
 * ローカル動作確認用サーバ。フロントエンド配信＋インメモリAPIを同一オリジンで提供する。
 * 使い方: node scripts/local-server.js [port]  → http://localhost:3000
 * データはメモリ上のみ（再起動で消える）。AWSへのデプロイは不要。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { createHandler, createMemoryStore } = require('../backend/app');

const handler = createHandler(createMemoryStore());
const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'index.html'));
const STATIC_FILES = {
  '/manifest.json': ['manifest.json', 'application/manifest+json; charset=utf-8'],
  '/sw.js': ['sw.js', 'application/javascript; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};

const ROUTES = [
  ['POST', /^\/rooms$/, 'POST /rooms', []],
  ['GET', /^\/rooms\/([A-Z0-9]{8})$/, 'GET /rooms/{roomId}', ['roomId']],
  ['GET', /^\/rooms\/([A-Z0-9]{8})\/info$/, 'GET /rooms/{roomId}/info', ['roomId']],
  ['POST', /^\/rooms\/([A-Z0-9]{8})\/join$/, 'POST /rooms/{roomId}/join', ['roomId']],
  ['POST', /^\/rooms\/([A-Z0-9]{8})\/agree$/, 'POST /rooms/{roomId}/agree', ['roomId']],
  ['POST', /^\/rooms\/([A-Z0-9]{8})\/action$/, 'POST /rooms/{roomId}/action', ['roomId']],
  ['POST', /^\/rooms\/([A-Z0-9]{8})\/next$/, 'POST /rooms/{roomId}/next', ['roomId']],
];

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(indexHtml);
    return;
  }
  if (STATIC_FILES[url.pathname]) {
    const [file, type] = STATIC_FILES[url.pathname];
    res.writeHead(200, { 'Content-Type': type });
    res.end(fs.readFileSync(path.join(__dirname, '..', 'frontend', file)));
    return;
  }
  if (url.pathname === '/config.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end('window.POKER_CONFIG = { apiEndpoint: "" };');
    return;
  }
  for (const [method, pattern, routeKey, paramNames] of ROUTES) {
    const m = url.pathname.match(pattern);
    if (req.method !== method || !m) continue;
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', async () => {
      const pathParameters = {};
      paramNames.forEach((name, i) => { pathParameters[name] = m[i + 1]; });
      const result = await handler({
        routeKey,
        pathParameters,
        queryStringParameters: Object.fromEntries(url.searchParams),
        body: body || undefined,
      });
      res.writeHead(result.statusCode, result.headers);
      res.end(result.body);
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
});

const port = Number(process.argv[2] || 3000);
server.listen(port, () => {
  console.log(`ローカード捨てちゃったポーカー ローカルサーバ: http://localhost:${port}`);
});
