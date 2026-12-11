/* MosTex — единый сервер для запуска и демонстрации.
 * Запуск:  node serve.js
 *
 * Делает три вещи:
 *  1. Раздаёт приложение для телефона (папка app/) на порту 8000;
 *  2. Запускает симулятор досок (виртуальные доски на портах 8081–8083);
 *  3. Проксирует запросы /p/<порт>/… на эти доски — чтобы приложение
 *     работало и в HTTPS-превью (там прямые http://-запросы блокируются).
 *
 * Реальное использование на телефоне: откройте http://<IP-компьютера>:8000
 * в той же Wi-Fi сети. Тогда доски доступны напрямую по IP:8081 и т.д.
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const APP_DIR = path.join(__dirname, 'app');
const SIM_SCRIPT = path.join(__dirname, 'simulator', 'server.js');
const PORT = parseInt(process.env.PORT || '8000', 10);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

/* ---------- Симулятор досок (дочерний процесс) ---------- */
const sim = spawn(process.execPath, [SIM_SCRIPT], {
  env: { ...process.env, BOARDS: process.env.BOARDS || '3', BASE_PORT: process.env.BASE_PORT || '8081' },
});
sim.stdout.on('data', (d) => process.stdout.write(`[sim] ${d}`));
sim.stderr.on('data', (d) => process.stderr.write(`[sim] ${d}`));
sim.on('exit', (code) => console.log(`[sim] симулятор завершён (код ${code})`));

/* ---------- Статические файлы ---------- */
function serveStatic(req, res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  const filePath = path.normalize(path.join(APP_DIR, rel));
  if (!filePath.startsWith(APP_DIR)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
}

/* ---------- Прокси /p/<порт>/… -> http://127.0.0.1:<порт>/… ---------- */
function serveProxy(req, res, port, rest) {
  const proxied = http.request({
    host: '127.0.0.1',
    port,
    path: '/' + rest,
    method: req.method,
    headers: { ...req.headers, host: `127.0.0.1:${port}` },
  }, (upstream) => {
    res.writeHead(upstream.statusCode, upstream.headers);
    upstream.pipe(res);
  });
  proxied.on('error', () => {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end('{"ok":false,"error":"board unreachable"}');
  });
  req.pipe(proxied);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const proxyMatch = url.pathname.match(/^\/p\/(\d{1,5})\/?(.*)$/);
  if (proxyMatch) {
    const port = Number(proxyMatch[1]);
    if (port < 1 || port > 65535) { res.writeHead(400); res.end('Bad port'); return; }
    serveProxy(req, res, port, proxyMatch[2]);
    return;
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    serveStatic(req, res, url.pathname);
    return;
  }
  res.writeHead(405); res.end('Method not allowed');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n╔══════════════════════════════════════════════╗');
  console.log('║  MosTex запущен!                             ║');
  console.log('╠══════════════════════════════════════════════╣');
  console.log(`║  Приложение:  http://0.0.0.0:${PORT}            ║`);
  console.log('║  Доски-симуляторы: порты 8081–8083           ║');
  console.log('╚══════════════════════════════════════════════╝');
  console.log('На телефоне (тот же Wi-Fi) откройте http://<IP-этого-компьютера>:' + PORT);
});
