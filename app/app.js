/* MosTex — приложение управления электронными досками по Wi-Fi.
 * Доски отдают HTTP API:
 *   GET  /api/ping    -> {"ok": true}
 *   GET  /api/status  -> {"id","name","power","uptime","ip"}
 *   POST /api/power   {"state": true|false} -> {"ok": true, "power": bool}
 *
 * Доска-симулятор слушает порты 8081–8083, реальная прошивка — порт 80,
 * поэтому поиск перебирает оба варианта, а добавление вручную принимает IP:порт.
 * В демо-режиме (HTTPS-превью) доски доступны через относительный прокси /p/<порт>/.
 */
'use strict';

const API = { ping: '/api/ping', status: '/api/status', power: '/api/power' };
const STORAGE_KEY = 'mostex.boards.v2';
const POLL_MS = 5000;
const REQ_TIMEOUT_MS = 2500;      // управляющие запросы
const SCAN_TIMEOUT_MS = 800;      // быстрые запросы при сканировании
const SCAN_CONCURRENCY = 32;
const SCAN_PORTS = [80, 8081];    // 80 — реальные доски, 8081 — симулятор (дальше 8082–8083 по эвристике)
const SIM_EXTRA_PORTS = [8082, 8083];
// Подсети, которые сканируем при поиске досок (телефон и доски — в одной Wi-Fi сети)
const SCAN_SUBNETS = ['192.168.1', '192.168.0', '192.168.43', '10.0.0', '192.168.88', '172.16.0'];

// Демо-режим: HTTPS-превью не может ходить на http://IP напрямую (mixed content),
// поэтому виртуальные доски доступны через относительный прокси /p/<порт>/.
const DEMO_MODE = location.protocol === 'https:' || new URLSearchParams(location.search).has('demo');
const DEMO_PORTS = [8081, 8082, 8083];

const $ = (id) => document.getElementById(id);
const els = {
  list: $('boardList'),
  empty: $('emptyState'),
  bulk: $('bulkPanel'),
  scanBtn: $('scanBtn'),
  addBtn: $('addBtn'),
  hint: $('hint'),
  scanProgress: $('scanProgress'),
  scanFill: $('scanFill'),
  scanText: $('scanText'),
  netStatus: $('netStatus'),
  netText: $('netText'),
  addModal: $('addModal'),
  ipInput: $('ipInput'),
  ipError: $('ipError'),
  cancelAdd: $('cancelAdd'),
  confirmAdd: $('confirmAdd'),
  allOffBtn: $('allOffBtn'),
  allOnBtn: $('allOnBtn'),
  toasts: $('toasts'),
};

/** @type {Map<string, object>} ключ host:port -> доска */
const boards = new Map();
let scanning = false;
let pollTimer = null;

/* ---------- Утилиты ---------- */

function toast(msg, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  els.toasts.appendChild(el);
  setTimeout(() => { el.classList.add('leaving'); setTimeout(() => el.remove(), 320); }, 3200);
}

const boardKey = (b) => `${b.host}:${b.port || 80}`;
const boardLabel = (b) => b.viaProxy ? `демо · порт ${b.port}` : `${b.host}${b.port && b.port !== 80 ? ':' + b.port : ''}`;

function boardOrigin(b) {
  if (b.viaProxy) return `${location.origin}/p/${b.port}`;
  return `http://${b.host}${b.port && b.port !== 80 ? ':' + b.port : ''}`;
}
const boardUrl = (b, path) => boardOrigin(b) + path;

function save() {
  // демо-доски не сохраняем: они создаются заново при демо-режиме
  localStorage.setItem(STORAGE_KEY, JSON.stringify(
    [...boards.values()].filter(b => !b.viaProxy).map(b => ({ host: b.host, port: b.port || 80, name: b.name, id: b.id }))
  ));
}

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    for (const b of raw) {
      if (b && b.host) {
        const port = b.port || 80;
        boards.set(`${b.host}:${port}`, {
          host: b.host, port, name: b.name || 'Доска', id: b.id || null,
          power: null, online: false, uptime: null,
        });
      }
    }
  } catch { /* повреждённые данные — игнорируем */ }
}

function fetchJson(url, options = {}, timeoutMs = REQ_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  return fetch(url, { ...options, signal: ctrl.signal })
    .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .finally(() => clearTimeout(t));
}

function fmtUptime(sec) {
  if (sec == null) return null;
  const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
  if (d) return `${d} дн. ${h} ч`;
  if (h) return `${h} ч ${m} мин`;
  return `${m} мин`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------- Сеть ---------- */

function updateNetStatus() {
  const online = navigator.onLine;
  els.netStatus.classList.toggle('online', online);
  els.netStatus.classList.toggle('offline', !online);
  els.netText.textContent = online ? 'Wi-Fi' : 'Нет сети';
}
window.addEventListener('online', updateNetStatus);
window.addEventListener('offline', updateNetStatus);

/* ---------- Опрос досок ---------- */

async function refreshBoard(board) {
  try {
    const st = await fetchJson(boardUrl(board, API.status));
    board.online = true;
    board.power = !!st.power;
    board.name = st.name || board.name;
    board.id = st.id || board.id;
    board.uptime = st.uptime ?? null;
  } catch {
    board.online = false;
    board.power = null;
  }
  render();
}

async function refreshAll() {
  await Promise.all([...boards.values()].map(refreshBoard));
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(refreshAll, POLL_MS);
}
function stopPolling() { if (pollTimer) clearInterval(pollTimer); pollTimer = null; }

/* ---------- Поиск досок в сети ---------- */

async function probeOrigin(origin, timeoutMs = SCAN_TIMEOUT_MS) {
  try {
    const r = await fetchJson(origin + API.ping, {}, timeoutMs);
    return r && r.ok === true;
  } catch { return false; }
}

/** Проверяет хост на стандартных портах. Возвращает список найденных портов. */
async function probeHost(host) {
  const found = [];
  for (const port of SCAN_PORTS) {
    const origin = `http://${host}${port !== 80 ? ':' + port : ''}`;
    if (await probeOrigin(origin)) {
      found.push(port);
      // Симулятор поднимает несколько досок подряд (8081, 8082, 8083…)
      if (port === 8081) {
        for (const extra of SIM_EXTRA_PORTS) {
          if (await probeOrigin(`http://${host}:${extra}`)) found.push(extra);
        }
      }
      break; // реальная доска и симулятор на одном хосте — редкий случай
    }
  }
  return found;
}

async function scanNetwork() {
  if (scanning) return;
  scanning = true;
  els.scanBtn.disabled = true;
  els.scanProgress.hidden = false;

  let totalFound = 0;
  for (const prefix of SCAN_SUBNETS) {
    const hosts = [];
    for (let i = 1; i <= 254; i++) hosts.push(`${prefix}.${i}`);
    let idx = 0, done = 0;
    const total = hosts.length;

    els.scanText.textContent = `Сканирование подсети ${prefix}.0/24…`;
    const workers = Array.from({ length: SCAN_CONCURRENCY }, async () => {
      while (idx < hosts.length) {
        const host = hosts[idx++];
        const ports = await probeHost(host);
        for (const port of ports) {
          const key = `${host}:${port}`;
          if (!boards.has(key)) {
            boards.set(key, {
              host, port, name: 'Доска', id: null,
              power: null, online: false, uptime: null,
            });
            totalFound++;
          }
        }
        done++;
        els.scanFill.style.width = `${Math.round(done / total * 100)}%`;
        els.scanText.textContent = `Сканирование ${prefix}.0/24 — проверено ${done} из ${total}`;
      }
    });
    await Promise.all(workers);

    if (totalFound > 0) { render(); save(); break; } // доски найдены — дальше не сканируем
  }

  els.scanProgress.hidden = true;
  els.scanBtn.disabled = false;
  scanning = false;

  if (totalFound > 0) {
    toast(`Найдено досок: ${totalFound}`, 'success');
    els.hint.textContent = 'Доски найдены. Управляйте питанием кнопками на карточках.';
    refreshAll();
  } else {
    toast('Доски не найдены. Проверьте Wi-Fi и попробуйте добавить по IP.', 'error');
    els.hint.textContent = 'Доски не найдены. Убедитесь, что телефон подключён к той же Wi-Fi сети, что и доски, или добавьте доску вручную по IP.';
  }
}

/* ---------- Управление питанием ---------- */

async function setPower(board, state, btn) {
  if (btn) btn.disabled = true;
  try {
    const r = await fetchJson(boardUrl(board, API.power), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state }),
    });
    board.power = !!r.power;
    board.online = true;
    toast(state ? `✅ ${board.name} включена` : `⏻ ${board.name} выключена`, 'success');
  } catch {
    board.online = false;
    toast(`❌ ${board.name} не отвечает (${boardLabel(board)})`, 'error');
  } finally {
    if (btn) btn.disabled = false;
    render();
  }
}

async function setPowerAll(state) {
  const list = [...boards.values()];
  if (!list.length) return;
  els.allOffBtn.disabled = els.allOnBtn.disabled = true;
  const results = await Promise.allSettled(list.map(b => setPower(b, state)));
  const ok = results.filter(r => r.status === 'fulfilled').length;
  toast(state ? `Включено досок: ${ok} из ${list.length}` : `Выключено досок: ${ok} из ${list.length}`, ok === list.length ? 'success' : 'error');
  els.allOffBtn.disabled = els.allOnBtn.disabled = false;
  refreshAll();
}

/* ---------- Рендер ---------- */

function render() {
  els.list.innerHTML = '';
  const list = [...boards.values()];
  els.empty.style.display = list.length ? 'none' : 'block';
  els.bulk.hidden = list.length === 0;

  for (const b of list) {
    const card = document.createElement('article');
    card.className = 'board-card' + (b.online && b.power === false ? ' is-off' : '') + (!b.online ? ' is-unreachable' : '');

    const statusCls = !b.online ? 'unreachable' : (b.power ? 'on' : 'off');
    const statusTxt = !b.online ? 'Не отвечает' : (b.power ? 'Включена' : 'Выключена');
    const uptime = b.online ? fmtUptime(b.uptime) : null;

    card.innerHTML = `
      <div class="board-head">
        <span class="board-icon">${b.online && b.power ? '🟢' : '⚪'}</span>
        <span class="board-name">${escapeHtml(b.name)}</span>
        <button class="board-remove" title="Убрать из списка" aria-label="Убрать доску">✕</button>
      </div>
      <div class="board-meta">
        <span class="status-pill ${statusCls}"><span class="dot"></span>${statusTxt}</span>
        <span>IP: <code>${escapeHtml(boardLabel(b))}</code></span>
        ${uptime ? `<span>Работает: ${uptime}</span>` : ''}
      </div>
      <div class="board-actions">
        <button class="btn btn-power-on" ${!b.online || b.power === true ? 'disabled' : ''}>⏻ Включить</button>
        <button class="btn btn-power-off" ${!b.online || b.power === false ? 'disabled' : ''}>⏻ Выключить</button>
      </div>`;

    const [onBtn, offBtn] = card.querySelectorAll('.board-actions .btn');
    onBtn.addEventListener('click', () => setPower(b, true, onBtn));
    offBtn.addEventListener('click', () => setPower(b, false, offBtn));
    card.querySelector('.board-remove').addEventListener('click', () => {
      boards.delete(boardKey(b));
      save();
      render();
      toast(`Доска ${boardLabel(b)} убрана из списка`);
    });

    els.list.appendChild(card);
  }
}

/* ---------- Добавление по IP (или IP:порт) ---------- */

function openAddModal() {
  els.ipError.hidden = true;
  els.ipInput.value = '';
  els.addModal.hidden = false;
  setTimeout(() => els.ipInput.focus(), 50);
}
function closeAddModal() { els.addModal.hidden = true; }

function parseHostPort(input) {
  const m = input.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::(\d{1,5}))?$/);
  if (!m) return null;
  const octets = m.slice(1, 5).map(Number);
  if (octets.some(n => n > 255)) return null;
  const port = m[5] ? Number(m[5]) : 80;
  if (port < 1 || port > 65535) return null;
  return { host: octets.join('.'), port };
}

async function confirmAdd() {
  const parsed = parseHostPort(els.ipInput.value);
  if (!parsed) {
    els.ipError.textContent = 'Введите IPv4-адрес, например 192.168.1.42 или 192.168.1.10:8081';
    els.ipError.style.color = '#f87171';
    els.ipError.hidden = false;
    return;
  }
  els.confirmAdd.disabled = true;
  els.ipError.textContent = 'Проверка доски…';
  els.ipError.hidden = false;
  els.ipError.style.color = 'var(--text-dim)';

  const origin = `http://${parsed.host}${parsed.port !== 80 ? ':' + parsed.port : ''}`;
  const isBoard = await probeOrigin(origin, REQ_TIMEOUT_MS);
  els.confirmAdd.disabled = false;
  if (!isBoard) {
    els.ipError.textContent = 'По этому адресу доска MosTex не отвечает. Проверьте IP, порт и Wi-Fi.';
    els.ipError.style.color = '#f87171';
    return;
  }
  const key = `${parsed.host}:${parsed.port}`;
  if (!boards.has(key)) {
    boards.set(key, { ...parsed, name: 'Доска', id: null, power: null, online: false, uptime: null });
  }
  save();
  closeAddModal();
  render();
  refreshBoard(boards.get(key));
  toast(`Доска ${parsed.host}:${parsed.port} добавлена`, 'success');
}

/* ---------- Демо-режим (виртуальные доски через прокси) ---------- */

function addDemoBoards() {
  DEMO_PORTS.forEach((port, i) => {
    const key = `demo:${port}`;
    if (!boards.has(key)) {
      boards.set(key, {
        host: 'demo', port, viaProxy: true, name: `Демо-доска ${i + 1}`, id: null,
        power: null, online: false, uptime: null,
      });
    }
  });
  els.hint.textContent = 'Демо-режим: показаны виртуальные доски — управляйте ими как настоящими. Для реальных досок откройте приложение по HTTP в локальной Wi-Fi сети.';
}

/* ---------- Инициализация ---------- */

els.scanBtn.addEventListener('click', scanNetwork);
els.addBtn.addEventListener('click', openAddModal);
els.cancelAdd.addEventListener('click', closeAddModal);
els.confirmAdd.addEventListener('click', confirmAdd);
els.ipInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') confirmAdd(); });
els.addModal.addEventListener('click', (e) => { if (e.target === els.addModal) closeAddModal(); });
els.allOffBtn.addEventListener('click', () => setPowerAll(false));
els.allOnBtn.addEventListener('click', () => setPowerAll(true));

load();
if (DEMO_MODE) addDemoBoards();
updateNetStatus();
render();
if (boards.size) { refreshAll(); startPolling(); }
