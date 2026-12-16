/* ============================================================
   LAYOUT OUTBOUND RETAIL — app.js
   Consolidado y corregido · 2026-12-16
   ============================================================ */

'use strict';

/* ------------------------------------------------------------
   1. Constantes y utilidades
------------------------------------------------------------ */

const STORAGE_KEY  = 'layoutData';
const AUTOSAVE_MS  = 900;   // debounce del autoguardado
const STATUS_MS    = 3200;  // duración del mensaje de estado

/* Filas físicas por columna (C1..C14) → total 157 posiciones */
const ROWS_BY_COLUMN = [
  12, 12, 12, 12, 12, 12,
  7,
  12,
  11, 11, 11, 11, 11, 11
];

/* Etapa mostrada en la cabecera de cada columna.
   ⚠️ Antes era `colIndex < 4 ? 'ARMADO' : 'DESPACHO'`, que no coincidía
   con la agrupación física de ROWS_BY_COLUMN. Ahora es explícito:
   ajusta este arreglo al corte real del almacén. */
const STAGE_BY_COLUMN = [
  'ARMADO', 'ARMADO', 'ARMADO', 'ARMADO',
  'DESPACHO', 'DESPACHO', 'DESPACHO', 'DESPACHO',
  'DESPACHO', 'DESPACHO', 'DESPACHO', 'DESPACHO', 'DESPACHO', 'DESPACHO'
];

const DEFAULT_STATUS = 'ARMADO';

const fallbackConfig = {
  columns: 14,
  rowsByColumn: ROWS_BY_COLUMN,
  stageByColumn: STAGE_BY_COLUMN,
  statusOptions: ['ARMADO', 'ETIQUETADO', 'AUDITORIA', 'REALIZADO'],
  clients: [
    { id: 'promart',   name: 'PROMART',    logo: 'assets/logos/promart.png' },
    { id: 'sodimac',   name: 'SODIMAC',    logo: 'assets/logos/sodimac.png' },
    { id: 'cencosud',  name: 'CENCOSUD',   logo: 'assets/logos/cencosud.png' },
    { id: 'mayorsa',   name: 'MAYORSA',    logo: 'assets/logos/mayorsa.png' },
    { id: 'corp-vega', name: 'CORP. VEGA', logo: 'assets/logos/corp-vega.png' },
    { id: 'tottus',    name: 'TOTTUS',     logo: 'assets/logos/tottus.png' },
    { id: 'sspp',      name: 'SSPP',       logo: 'assets/logos/sspp.png' }
  ],
  leaders: []
};

const $ = (id) => document.getElementById(id);

/* Escape anti-XSS: obligatorio porque clientes y líderes pueden venir
   de una hoja de cálculo editable e ir a parar a innerHTML. */
const esc = (value = '') =>
  String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));

const pad2 = (n) => String(n).padStart(2, '0');

/* Convierte un estado en clase CSS: 'AUDITORIA' → 'auditoria'.
   Así, añadir un estado nuevo solo requiere tocar statusOptions + CSS. */
const slug = (value = '') =>
  String(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\\u0300-\\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'empty';

const reduceMotion =
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* Placeholders SVG (makeLogo ya existía; makePhoto estaba muerto y
   ahora sí se usa como respaldo de las fotos de líderes) */
const makeLogo = (text) => {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="260" height="90">
      <rect width="100%" height="100%" rx="18" fill="#e5e7eb"/>
      <text x="50%" y="55%" dominant-baseline="middle" text-anchor="middle"
        font-family="Arial" font-size="24" font-weight="800" fill="#111827">
        ${text}
      </text>
    </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
};

const makePhoto = (text) => {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="400" height="500">
      <rect width="100%" height="100%" fill="#1e293b"/>
      <circle cx="200" cy="170" r="80" fill="#3b82f6"/>
      <rect x="95" y="285" width="210" height="130" rx="65" fill="#334155"/>
      <text x="50%" y="88%" dominant-baseline="middle" text-anchor="middle"
        font-family="Arial" font-size="28" font-weight="800" fill="#f8fafc">
        ${text}
      </text>
    </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
};

/* ------------------------------------------------------------
   2. Estado de la aplicación
------------------------------------------------------------ */

let config = {};
let state = [];
let selectedCell = null;
let statusTimer = null;
let autosaveTimer = null;

/* Referencias vivas al DOM del tablero, para actualizar una sola
   celda en vez de reconstruir las 157 en cada cambio */
const cellEls = [];
const headerEls = [];

/* ------------------------------------------------------------
   3. Configuración
------------------------------------------------------------ */

function hasAppsScript() {
  return typeof google !== 'undefined' && !!(google.script && google.script.run);
}

/* Antes esta función descartaba TODO lo que enviara el servidor salvo
   `leaders`. Ahora respeta cada campo válido y cae al fallback por campo. */
function normalizeConfig(cfg = {}) {
  const columns = Number(cfg.columns) > 0
    ? Math.floor(Number(cfg.columns))
    : fallbackConfig.columns;

  const rowsOk = Array.isArray(cfg.rowsByColumn) &&
                 cfg.rowsByColumn.length === columns;

  const rowsByColumn = rowsOk
    ? cfg.rowsByColumn.map((n) => Math.max(1, Math.floor(Number(n)) || 1))
    : (columns === fallbackConfig.columns
        ? fallbackConfig.rowsByColumn.slice()
        : Array.from({ length: columns }, () => 12));

  const stagesOk = Array.isArray(cfg.stageByColumn) &&
                   cfg.stageByColumn.length === columns;

  const stageByColumn = stagesOk
    ? cfg.stageByColumn.map(String)
    : (columns === fallbackConfig.columns
        ? fallbackConfig.stageByColumn.slice()
        : Array.from({ length: columns }, () => 'DESPACHO'));

  const statusOptions = Array.isArray(cfg.statusOptions) && cfg.statusOptions.length
    ? cfg.statusOptions.map(String)
    : fallbackConfig.statusOptions.slice();

  const clients = Array.isArray(cfg.clients) && cfg.clients.length
    ? cfg.clients
        .filter((c) => c && c.id)
        .map((c) => ({
          id: String(c.id),
          name: String(c.name || c.id),
          logo: String(c.logo || '')
        }))
    : fallbackConfig.clients.slice();

  const leaders = Array.isArray(cfg.leaders)
    ? cfg.leaders
        .filter((p) => p && p.name)
        .map((p) => ({ name: String(p.name), photo: String(p.photo || '') }))
    : fallbackConfig.leaders.slice();

  return { columns, rowsByColumn, stageByColumn, statusOptions, clients, leaders };
}

const getRowsForColumn = (c) => config.rowsByColumn[c];
const getColumnHeader  = (c) => config.stageByColumn[c] || '';
const getDefaultStatus = () => config.statusOptions[0] || DEFAULT_STATUS;
const getClientById    = (id) => config.clients.find((c) => c.id === id);

/* ------------------------------------------------------------
   4. Modelo de datos
------------------------------------------------------------ */

function buildEmptyState() {
  return Array.from({ length: config.columns }, (_, c) =>
    Array.from({ length: getRowsForColumn(c) }, () => ({
      clientId: '',
      status: getDefaultStatus()
    }))
  );
}

function normalizeState(saved) {
  if (!Array.isArray(saved)) return buildEmptyState();

  return Array.from({ length: config.columns }, (_, c) => {
    const col = Array.isArray(saved[c]) ? saved[c] : [];

    return Array.from({ length: getRowsForColumn(c) }, (_, r) => {
      const cell = col[r] || {};
      const clientId = cell.clientId && getClientById(cell.clientId)
        ? String(cell.clientId)
        : '';

      return {
        clientId,
        status: config.statusOptions.includes(cell.status)
          ? cell.status
          : getDefaultStatus()
      };
    });
  });
}

/* ------------------------------------------------------------
   5. Persistencia (autoguardado + manejo de errores)
------------------------------------------------------------ */

function stamp(prefix) {
  const el = $('lastSaved');            // antes no existía → TypeError
  if (el) el.textContent = `${prefix}: ${new Date().toLocaleString('es-PE')}`;
}

function persist(silent = false) {
  if (hasAppsScript()) {
    google.script.run
      .withSuccessHandler(() => {
        stamp('Último guardado');
        if (!silent) setStatus('Layout guardado correctamente.');
      })
      .withFailureHandler((err) => {
        setStatus(`No se pudo guardar: ${err && err.message ? err.message : 'error del servidor'}`);
      })
      .saveLayoutData(state);
    return;
  }

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    stamp('Último guardado local');
    if (!silent) setStatus('Layout guardado correctamente en el navegador.');
  } catch (error) {
    setStatus('No se pudo guardar localmente (almacenamiento no disponible).');
  }
}

/* El tablero vive en un TV que puede refrescarse: cada cambio se
   guarda solo, sin depender de que alguien pulse "Guardar". */
function schedulePersist() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => persist(true), AUTOSAVE_MS);
}

function saveLayout() {
  clearTimeout(autosaveTimer);
  persist(false);
}

function loadSavedLocal() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY));
  } catch (error) {
    return null;
  }
}

/* ------------------------------------------------------------
   6. Mensajes de estado
------------------------------------------------------------ */

function setStatus(text) {
  const el = $('status');
  if (!el) return;

  el.textContent = text;

  clearTimeout(statusTimer);           // antes el timer anterior borraba
  statusTimer = setTimeout(() => {     // el mensaje nuevo a mitad de camino
    el.textContent = '';
  }, STATUS_MS);
}

/* ------------------------------------------------------------
   7. Selectores
------------------------------------------------------------ */

function fillSelectors() {
  const clientOpts = config.clients
    .map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`)
    .join('');

  const statusOpts = config.statusOptions
    .map((s) => `<option value="${esc(s)}">${esc(s)}</option>`)
    .join('');

  $('clientSelect').innerHTML = clientOpts;
  $('statusSelect').innerHTML = statusOpts;

  $('columnSelect').innerHTML = Array.from(
    { length: config.columns },
    (_, i) => `<option value="${i}">C${i + 1} · ${esc(getColumnHeader(i))} (${getRowsForColumn(i)})</option>`
  ).join('');

  $('modalClientSelect').innerHTML =
    '<option value="">Sin asignar</option>' + clientOpts;

  $('modalStatusSelect').innerHTML = statusOpts;
}

/* ------------------------------------------------------------
   8. Render
------------------------------------------------------------ */

function cellMarkup(c, r) {
  const data = state[c][r];
  const slot = pad2(r + 1);

  if (!data.clientId) {
    return `
      <div class="badge-row">
        <span class="badge empty">DISPONIBLE</span>
        <span class="slot-id">${slot}</span>
      </div>

      <div class="logo-wrap">
        <div class="empty-text">Sin asignación</div>
      </div>

      <div class="client-name">-</div>`;
  }

  const client = getClientById(data.clientId) ||
    { name: 'Cliente no encontrado', logo: makeLogo('N/A') };

  const logo = client.logo || makeLogo(client.name);

  return `
    <div class="badge-row">
      <span class="badge ${slug(data.status)}">${esc(data.status)}</span>
      <span class="slot-id">${slot}</span>
    </div>

    <div class="logo-wrap">
      <img class="logo" src="${esc(logo)}" alt="${esc(client.name)}"
           data-fallback="${esc(makeLogo(client.name))}">
    </div>

    <div class="client-name">${esc(client.name)}</div>`;
}

function paintCell(c, r) {
  const el = cellEls[c][r];
  const data = state[c][r];

  el.className = data.clientId
    ? `cell ${slug(data.status)}`
    : 'cell empty';

  el.innerHTML = cellMarkup(c, r);

  el.setAttribute(
    'aria-label',
    data.clientId
      ? `Columna ${c + 1}, posición ${pad2(r + 1)}: ${(getClientById(data.clientId) || {}).name || data.clientId}, estado ${data.status}`
      : `Columna ${c + 1}, posición ${pad2(r + 1)}: disponible`
  );
}

function paintHeader(c) {
  const rowCount = getRowsForColumn(c);
  const used = state[c].filter((cell) => cell.clientId).length;
  const progress = rowCount ? Math.round((used / rowCount) * 100) : 0;

  headerEls[c].innerHTML = `
    <div class="column-top">
      <div>
        <div class="column-stage">${esc(getColumnHeader(c))}</div>
        <div class="column-number">C${c + 1}</div>
      </div>

      <div class="column-count">${used}/${rowCount}</div>
    </div>

    <div class="progress-track">
      <div class="progress-fill" style="width:${progress}%"></div>
    </div>`;
}

function renderMetrics() {
  let total = 0;
  let occupied = 0;
  let done = 0;

  /* Un solo recorrido en lugar de tres .filter() sobre state.flat() */
  for (let c = 0; c < config.columns; c++) {
    for (let r = 0; r < state[c].length; r++) {
      total++;
      if (state[c][r].clientId) {
        occupied++;
        if (state[c][r].status === 'REALIZADO') done++;
      }
    }
  }

  const available = total - occupied;
  const pct = total ? Math.round((occupied / total) * 100) : 0;

  $('metrics').innerHTML = `
    <div class="metric-card">
      <div class="metric-label">Total posiciones</div>
      <div class="metric-value">${total}</div>
      <div class="metric-sub">Capacidad total del layout</div>
    </div>

    <div class="metric-card">
      <div class="metric-label">Ocupadas</div>
      <div class="metric-value">${occupied}</div>
      <div class="metric-sub">${pct}% de ocupación</div>
    </div>

    <div class="metric-card">
      <div class="metric-label">Disponibles</div>
      <div class="metric-value">${available}</div>
      <div class="metric-sub">Espacios libres para asignación</div>
    </div>

    <div class="metric-card">
      <div class="metric-label">Realizadas</div>
      <div class="metric-value">${done}</div>
      <div class="metric-sub">Posiciones finalizadas</div>
    </div>`;
}

/* Construcción completa: solo al cargar o al reiniciar */
function render() {
  const container = $('layout');

  container.innerHTML = '';
  cellEls.length = 0;
  headerEls.length = 0;

  const frag = document.createDocumentFragment();

  for (let c = 0; c < config.columns; c++) {
    const col = document.createElement('div');
    col.className = 'column';

    const header = document.createElement('div');
    header.className = 'column-header';
    headerEls[c] = header;
    col.appendChild(header);

    cellEls[c] = [];

    for (let r = 0; r < getRowsForColumn(c); r++) {
      const cell = document.createElement('div');
      cell.className = 'cell';
      cell.dataset.c = c;
      cell.dataset.r = r;
      cell.tabIndex = 0;                 // accesible por teclado
      cell.setAttribute('role', 'button');

      cellEls[c][r] = cell;
      col.appendChild(cell);
      paintCell(c, r);
    }

    paintHeader(c);
    frag.appendChild(col);
  }

  container.appendChild(frag);
  renderMetrics();
  applyFit();
}

/* Actualización puntual: no reconstruye el tablero completo */
function refreshCells(c, rows) {
  rows.forEach((r) => paintCell(c, r));
  paintHeader(c);
  renderMetrics();
  schedulePersist();
}

function renderLeaders() {
  const container = $('leaders');
  if (!container) return;

  const leaders = config.leaders || [];

  if (!leaders.length) {
    container.innerHTML = '';
    container.hidden = true;            // el CSS fuerza [hidden]
    return;
  }

  container.hidden = false;
  container.innerHTML = leaders.map((person, i) => `
    <div class="leader-card">
      <div class="leader-photo-wrap">
        <img class="leader-photo" src="${esc(person.photo || makePhoto(person.name))}"
             alt="${esc(person.name)}" data-fallback="${esc(makePhoto(person.name))}">
      </div>

      <div class="leader-info">
        <div class="leader-name">${esc(person.name)}</div>
        <div class="leader-tag">RESPONSABLE ${pad2(i + 1)}</div>
      </div>
    </div>`).join('');
}

/* Respaldo de imágenes rotas (logos inexistentes en assets/logos/).
   Delegado en captura: un solo listener para todo el documento. */
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement)) return;

  const fb = img.dataset.fallback;
  if (fb && img.src !== fb) {
    delete img.dataset.fallback;
    img.src = fb;
  }
}, true);

/* ------------------------------------------------------------
   9. Acciones
------------------------------------------------------------ */

const isColumnOccupied = (c) => state[c].some((cell) => cell.clientId);

async function assignClient() {
  const clientId = $('clientSelect').value;
  const status = $('statusSelect').value;
  const colIndex = Number($('columnSelect').value);
  const fullColumn = $('fullColumnMode').checked;

  if (!clientId) {
    setStatus('Selecciona un cliente.');
    return;
  }

  if (fullColumn) {
    if (isColumnOccupied(colIndex)) {
      const ok = await askConfirm(
        `La columna C${colIndex + 1} ya contiene datos. ¿Deseas reemplazarla completa?`
      );
      if (!ok) return;
    }

    const rows = [];
    for (let r = 0; r < getRowsForColumn(colIndex); r++) {
      state[colIndex][r] = { clientId, status };
      rows.push(r);
    }

    refreshCells(colIndex, rows);
    setStatus(`Columna ${pad2(colIndex + 1)} actualizada completamente.`);
    return;
  }

  const rowIndex = state[colIndex].findIndex((cell) => !cell.clientId);

  if (rowIndex === -1) {
    setStatus('La columna seleccionada ya está completa.');
    return;
  }

  state[colIndex][rowIndex] = { clientId, status };
  refreshCells(colIndex, [rowIndex]);

  setStatus(
    `Asignación realizada en columna ${pad2(colIndex + 1)}, posición ${pad2(rowIndex + 1)}.`
  );
}

async function resetLayout() {
  const ok = await askConfirm('¿Deseas limpiar todo el layout? Esta acción no se puede deshacer.');
  if (!ok) return;

  state = buildEmptyState();

  /* Antes solo se limpiaba la memoria: al recargar volvía todo */
  if (!hasAppsScript()) {
    try { localStorage.removeItem(STORAGE_KEY); } catch (error) { /* noop */ }
  }

  render();
  persist(true);
  setStatus('Layout reiniciado.');
}

/* ------------------------------------------------------------
   10. Modales (foco atrapado + Escape)
------------------------------------------------------------ */

let lastFocused = null;

const FOCUSABLE =
  'button, [href], select, input, textarea, [tabindex]:not([tabindex="-1"])';

function openBackdrop(id) {
  lastFocused = document.activeElement;
  const backdrop = $(id);
  backdrop.classList.add('show');

  const first = backdrop.querySelector(FOCUSABLE);
  if (first) first.focus();
}

function closeBackdrop(id) {
  $(id).classList.remove('show');
  if (lastFocused && typeof lastFocused.focus === 'function') lastFocused.focus();
}

function trapFocus(event, backdrop) {
  if (event.key !== 'Tab') return;

  const items = Array.from(backdrop.querySelectorAll(FOCUSABLE))
    .filter((el) => !el.disabled && el.offsetParent !== null);

  if (!items.length) return;

  const first = items[0];
  const last = items[items.length - 1];

  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function openModal(c, r) {
  selectedCell = { c, r };
  const cell = state[c][r];

  $('modalPosition').textContent = `C${c + 1} · Posición ${pad2(r + 1)}`;
  $('modalClientSelect').value = cell.clientId || '';
  $('modalStatusSelect').value = cell.status || getDefaultStatus();

  openBackdrop('modalBackdrop');
}

function closeModal() {
  selectedCell = null;
  closeBackdrop('modalBackdrop');
}

function saveCellFromModal() {
  if (!selectedCell) return;

  const { c, r } = selectedCell;
  const clientId = $('modalClientSelect').value;
  const status = $('modalStatusSelect').value;

  state[c][r] = clientId
    ? { clientId, status }
    : { clientId: '', status: getDefaultStatus() };

  closeModal();
  refreshCells(c, [r]);
  setStatus('Posición actualizada correctamente.');
}

function removeCellFromModal() {
  if (!selectedCell) return;

  const { c, r } = selectedCell;
  state[c][r] = { clientId: '', status: getDefaultStatus() };

  closeModal();
  refreshCells(c, [r]);
  setStatus('Posición liberada.');
}

/* Reemplazo no bloqueante de confirm() */
let confirmResolve = null;

function askConfirm(text) {
  return new Promise((resolve) => {
    confirmResolve = resolve;
    $('confirmText').textContent = text;
    openBackdrop('confirmBackdrop');
  });
}

function settleConfirm(value) {
  closeBackdrop('confirmBackdrop');
  const resolve = confirmResolve;
  confirmResolve = null;
  if (resolve) resolve(value);
}

/* ------------------------------------------------------------
   11. Efectos 3D y modo TV
------------------------------------------------------------ */

function init3DEffects() {
  if (reduceMotion) return;

  const layout = $('layout');

  /* Delegación: un listener para las 14 columnas, enlazado una sola
     vez (antes se reasignaba tras cada render) */
  layout.addEventListener('mousemove', (e) => {
    const col = e.target.closest('.column');
    if (!col) return;

    const rect = col.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const rotateX = 10 + ((rect.height / 2 - y) / rect.height) * 10;
    const rotateY = -6 + ((x - rect.width / 2) / rect.width) * 12;

    col.style.transform =
      `rotateX(${rotateX}deg) rotateY(${rotateY}deg) translateY(-2px)`;
  });

  layout.addEventListener('mouseout', (e) => {
    const col = e.target.closest('.column');
    if (!col) return;
    if (col.contains(e.relatedTarget)) return;

    /* Limpiar el inline devuelve el ángulo exacto del CSS.
       Antes se fijaba 10deg/-6deg y las columnas quedaban desalineadas. */
    col.style.transform = '';
  });
}

function applyFit() {
  const scene = $('scene');
  const layout = $('layout');
  if (!scene || !layout) return;

  if (!document.body.classList.contains('fit-mode')) {
    document.documentElement.style.setProperty('--fit-scale', '1');
    scene.style.height = '';
    return;
  }

  const available = scene.clientWidth - 12;
  const natural = layout.scrollWidth;
  const scale = natural > 0 ? Math.min(1, available / natural) : 1;

  document.documentElement.style.setProperty('--fit-scale', String(scale));
  scene.style.height = `${Math.ceil(layout.scrollHeight * scale) + 32}px`;
}

function toggleFit() {
  const on = document.body.classList.toggle('fit-mode');
  $('btnFit').setAttribute('aria-pressed', String(on));
  applyFit();
  setStatus(on ? 'Vista ajustada a pantalla.' : 'Vista a tamaño real.');
}

/* ------------------------------------------------------------
   12. Enlace de eventos
------------------------------------------------------------ */

function bindEvents() {
  $('btnAssign').addEventListener('click', assignClient);
  $('btnSave').addEventListener('click', saveLayout);
  $('btnReset').addEventListener('click', resetLayout);
  $('btnFit').addEventListener('click', toggleFit);

  $('modalCancel').addEventListener('click', closeModal);
  $('modalDelete').addEventListener('click', removeCellFromModal);
  $('modalSave').addEventListener('click', saveCellFromModal);

  $('confirmYes').addEventListener('click', () => settleConfirm(true));
  $('confirmNo').addEventListener('click', () => settleConfirm(false));

  $('modalBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modalBackdrop') closeModal();
  });

  $('confirmBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'confirmBackdrop') settleConfirm(false);
  });

  /* Un solo listener para las 157 celdas */
  const layout = $('layout');

  layout.addEventListener('click', (e) => {
    const cell = e.target.closest('.cell');
    if (!cell) return;
    openModal(Number(cell.dataset.c), Number(cell.dataset.r));
  });

  layout.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;

    const cell = e.target.closest('.cell');
    if (!cell) return;

    e.preventDefault();
    openModal(Number(cell.dataset.c), Number(cell.dataset.r));
  });

  document.addEventListener('keydown', (e) => {
    const confirmOpen = $('confirmBackdrop').classList.contains('show');
    const modalOpen = $('modalBackdrop').classList.contains('show');

    if (e.key === 'Escape') {
      if (confirmOpen) settleConfirm(false);
      else if (modalOpen) closeModal();
      return;
    }

    if (confirmOpen) trapFocus(e, $('confirmBackdrop'));
    else if (modalOpen) trapFocus(e, $('modalBackdrop'));
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(applyFit, 150);
  });

  /* Último intento de guardado al cerrar la pestaña */
  window.addEventListener('beforeunload', () => {
    if (!autosaveTimer || hasAppsScript()) return;
    clearTimeout(autosaveTimer);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (error) { /* noop */ }
  });
}

/* ------------------------------------------------------------
   13. Arranque
------------------------------------------------------------ */

function bootstrap(cfg, saved) {
  config = normalizeConfig(cfg);
  fillSelectors();
  renderLeaders();

  state = normalizeState(saved);

  render();
  bindEvents();
  init3DEffects();
}

function loadApp() {
  if (hasAppsScript()) {
    google.script.run
      .withSuccessHandler((cfg) => {
        google.script.run
          .withSuccessHandler((saved) => bootstrap(cfg, saved))
          .withFailureHandler((err) => {
            bootstrap(cfg, null);
            setStatus(`No se pudo cargar el layout guardado: ${err && err.message ? err.message : 'error del servidor'}`);
          })
          .getLayoutData();
      })
      .withFailureHandler((err) => {
        bootstrap(null, null);
        setStatus(`No se pudo cargar la configuración: ${err && err.message ? err.message : 'error del servidor'}`);
      })
      .getConfig();

    return;
  }

  bootstrap(null, loadSavedLocal());
  stamp('Datos cargados');
}

loadApp();