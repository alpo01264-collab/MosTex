/* MosTex — симулятор электронных досок.
 * Запуск:  node server.js
 * Создаёт N виртуальных досок, каждая со своим HTTP API на своём порту.
 * Телефон подключается к той же Wi-Fi сети и управляет досками через приложение.
 *
 * API каждой доски (идентично реальной прошивке):
 *   GET  /api/ping    -> {"ok": true}
 *   GET  /api/status  -> {"id","name","power","uptime","ip"}
 *   POST /api/power   {"state": bool} -> {"ok": true, "power": bool}
 */
'use strict';

const http = require('http');
const os = require('os');

const BOARD_COUNT = parseInt(process.env.BOARDS || '3', 10);
const BASE_PORT = parseInt(process.env.BASE_PORT || '8081', 10);
const BOOT_TIME = Date.now();

function localIp() {
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const a of ifs[name] || []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return '127.0.0.1';
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
  });
}

function createBoard(index) {
  const port = BASE_PORT + index;
  const id = `mostex-sim-${String(index + 1).padStart(2, '0')}`;
  const name = `Доска ${index + 1}`;
  const state = { power: true, startedAt: BOOT_TIME + index * 1000 };

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return sendJson(res, 204, {});
    const url = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && url.pathname === '/api/ping') {
      return sendJson(res, 200, { ok: true, id, name });
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
      return sendJson(res, 200, {
        id, name, power: state.power,
        uptime: Math.floor((Date.now() - state.startedAt) / 1000),
        ip: localIp(), port,
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/power') {
      const body = await readBody(req);
      if (typeof body.state !== 'boolean') return sendJson(res, 400, { ok: false, error: 'state must be boolean' });
      state.power = body.state;
      console.log(`[${name}] питание -> ${state.power ? 'ВКЛ' : 'ВЫКЛ'}`);
      return sendJson(res, 200, { ok: true, power: state.power });
    }
    return sendJson(res, 404, { ok: false, error: 'not found' });
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`📺 ${name} (${id}) — http://${localIp()}:${port}`);
  });
}

console.log('MosTex simulator — виртуальные доски запущены\n');
for (let i = 0; i < BOARD_COUNT; i++) createBoard(i);

console.log(`\nОткройте приложение на телефоне (тот же Wi-Fi) и нажмите «Найти доски».`);
console.log(`Для поиска по сети приложение сканирует подсети 192.168.1.0/24 и др.`);
console.log(`Если симулятор на другой подсети — добавьте доску вручную по IP: ${localIp()}:${BASE_PORT}`);
console.log(`\nОстановка: Ctrl+C\n`);
