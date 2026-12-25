// Collagen Command Center — панель аналитики (ванильный JS, без сборки).
// Все данные приходят из GET /api/overview и рендерятся через DOM API (textContent),
// чтобы тексты отзывов и значения событий не могли интерпретироваться как HTML.

const PERIOD_IDS = ['24h', '7d', '30d', '90d', '6m', '1y', 'all'];
const DEFAULT_PERIOD = '30d';
const EMPTY_TEXT = 'Пока нет данных — запустите приложение с включённой аналитикой или отправьте тестовые события';
const PERIOD_EMPTY_TEXT = 'За выбранный период данных нет';

const COLORS = {
  lime: '#d7ff4f',
  coral: '#ff7a59',
  sand: '#e6c88e',
  text: '#f1efe9',
  dim: '#a6a4a0',
  panel: '#131315',
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const CHART_HEIGHT = 264;
const CHART_MARGIN = { top: 16, right: 10, bottom: 28, left: 44 };

// ---------------------------------------------------------------------------
// Подписи
// ---------------------------------------------------------------------------

const PRESET_LABELS = {
  auto: 'Авто',
  grid: 'Сетка',
  bento: 'Бенто',
  hero: 'Герой',
  mosaic: 'Мозаика',
  stairs: 'Лестница',
  cinema: 'Кино',
  strip: 'Плёнка',
  organic: 'Органика',
  columns: 'Колонны',
  tiles: 'Плитка',
  fan: 'Веер',
  spotlight: 'Прожектор',
  custom: 'Свой пресет',
  unknown: 'Не указан',
};

const SHAPE_LABELS = {
  rect: 'Прямоугольник',
  round: 'Скруглённый',
  pill: 'Капсула',
  ellipse: 'Круг',
  arch: 'Арка',
  heart: 'Сердце',
  star: 'Звезда',
  blob: 'Капля',
  diamond: 'Ромб',
  hexagon: 'Шестиугольник',
  triangle: 'Треугольник',
  leaf: 'Лист',
  flower: 'Цветок',
  custom: 'Своя форма',
  unknown: 'Не указана',
};

const FEATURE_LABELS = {
  rotate: 'Поворот',
  keyframe: 'Ключевые кадры',
  custom_preset: 'Свой пресет',
  shape_draw: 'Своя форма',
  manual_layout: 'Ручная раскладка',
  video_clip: 'Видео в ячейке',
  background: 'Фон и палитра',
  crop: 'Кадрирование',
  crop_zoom: 'Зум кадрирования',
  motion_template: 'Шаблон движения',
  motion_preset: 'Пресет движения',
};

const FORMAT_LABELS = {
  png: 'PNG',
  jpeg: 'JPEG',
  pdf: 'PDF',
  mp4: 'MP4',
  webm: 'WebM',
  gif: 'GIF',
  live: 'Live Photo',
  unknown: 'Без формата',
};

const PLATFORM_LABELS = { linux: 'Linux', windows: 'Windows', macos: 'macOS', unknown: 'Неизвестно' };
const PLATFORM_COLORS = { linux: '#d7ff4f', windows: '#ff7a59', macos: '#e8e3d6', unknown: '#5f5e68' };
const PLATFORM_FALLBACK_COLORS = ['#8fb7ff', '#e6c88e', '#9be3c8'];
const SOURCE_LABELS = { new: 'с нуля', import: 'импорт', preset: 'пресеты', unknown: 'без источника' };
const FILL_LABELS = { cover: 'Заполнить', contain: 'Вписать', stretch: 'Растянуть', unknown: 'Без режима' };
const LIVE_SOURCE_LABELS = { ios: 'iOS', android: 'Android' };

// ---------------------------------------------------------------------------
// Форматирование
// ---------------------------------------------------------------------------

const intFormatter = new Intl.NumberFormat('ru-RU');

function fmtInt(n) {
  const value = Number(n);
  return intFormatter.format(Number.isFinite(value) ? Math.round(value) : 0);
}

function fmtAvg(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtShare(rate) {
  if (rate === null || rate === undefined) return '—';
  const pct = rate * 100;
  if (pct > 0 && pct < 10) return `${pct.toFixed(1).replace('.', ',')}%`;
  return `${Math.round(pct)}%`;
}

function fmtDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total < 60) return `${total} с`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  if (h > 0) return `${fmtInt(h)} ч ${m} мин`;
  if (total < 600 && sec >= 10) return `${m} мин ${sec} с`;
  return `${m} мин`;
}

function plural(n, forms) {
  const abs = Math.abs(Number(n) || 0) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return forms[2];
  if (last > 1 && last < 5) return forms[1];
  if (last === 1) return forms[0];
  return forms[2];
}

const dtfCache = new Map();
function dtf(options) {
  const key = JSON.stringify(options);
  if (!dtfCache.has(key)) {
    dtfCache.set(key, new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', ...options }));
  }
  return dtfCache.get(key);
}

function stripRuYear(value) {
  return value.replace(/\s*г\.$/, '');
}

function formatDayUtc(input) {
  return stripRuYear(dtf({ day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(input)));
}

function formatDayMonthUtc(input) {
  return dtf({ day: 'numeric', month: 'short' }).format(new Date(input));
}

function formatDateTimeUtc(input) {
  const d = new Date(input);
  return `${formatDayMonthUtc(d)}, ${dtf({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d)}`;
}

function formatLocalTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function hhmmUtc(input) {
  const d = new Date(input);
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

function periodPhraseFor(data) {
  return data.period.id === 'all' ? 'за всё время' : `за ${data.period.label}`;
}

function granularityFor(periodId) {
  if (periodId === '24h') return 'hour';
  if (periodId === 'all') return 'month';
  return 'day';
}

function granularityPhrase(granularity) {
  if (granularity === 'hour') return 'по часам';
  if (granularity === 'month') return 'по месяцам';
  return 'по дням';
}

function bucketTitle(point, granularity) {
  if (granularity === 'hour') {
    const start = new Date(point.start);
    const end = new Date(point.end || start.getTime() + 3600000);
    const sameDay = start.getUTCDate() === end.getUTCDate() && start.getUTCMonth() === end.getUTCMonth();
    return `${formatDayMonthUtc(start)}, ${hhmmUtc(start)}–${sameDay ? '' : `${formatDayMonthUtc(end)} `}${hhmmUtc(end)} UTC`;
  }
  if (granularity === 'month') {
    return stripRuYear(dtf({ month: 'long', year: 'numeric' }).format(new Date(point.start)));
  }
  return stripRuYear(dtf({ day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(point.start)));
}

function platformLabel(id) {
  if (!id) return 'Неизвестно';
  return PLATFORM_LABELS[id] || id;
}

function platformColor(id, fallbackIndex = 0) {
  return PLATFORM_COLORS[id] || PLATFORM_FALLBACK_COLORS[fallbackIndex % PLATFORM_FALLBACK_COLORS.length];
}

function formatPeriodRange(period) {
  const from = new Date(period.from);
  const to = new Date(period.to);
  if (period.id === 'all') {
    return `Данные с ${formatDayUtc(from)} по ${formatDayUtc(to)} UTC`;
  }
  if (period.id === '24h') {
    return `Период: ${formatDateTimeUtc(from)} — ${formatDateTimeUtc(to)} UTC`;
  }
  return `Период: ${formatDayMonthUtc(from)} — ${formatDayUtc(to)} UTC`;
}

// ---------------------------------------------------------------------------
// DOM-хелперы
// ---------------------------------------------------------------------------

function appendChildren(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === '') continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

function setChildren(node, ...children) {
  node.replaceChildren();
  appendChildren(node, children);
}

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'style') node.style.cssText = value; // CSSOM, а не inline-атрибут (дружелюбно к CSP)
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  appendChildren(node, children);
  return node;
}

function s(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.setAttribute('class', value);
    else if (key === 'style') node.style.cssText = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === '') continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const STAR_PATH = 'M12 2.7l2.86 5.8 6.4.93-4.63 4.51 1.09 6.37L12 17.3l-5.72 3.01 1.09-6.37L2.74 9.43l6.4-.93L12 2.7z';

function starSvg(size = 14) {
  return s('svg', { viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': 'true', focusable: 'false' }, s('path', { d: STAR_PATH, fill: 'currentColor' }));
}

function iconEmpty(size = 30) {
  return s(
    'svg',
    { viewBox: '0 0 32 32', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
    s('rect', { x: 3.5, y: 4.5, width: 25, height: 23, rx: 7 }),
    s('path', { d: 'M10 21.5v-4.5' }),
    s('path', { d: 'M16 21.5v-8' }),
    s('path', { d: 'M22 21.5v-6' }),
  );
}

function starsRow(rating, size = 13) {
  const row = h('span', { class: 'stars-row', 'aria-hidden': 'true' });
  for (let i = 1; i <= 5; i++) {
    row.append(h('span', { class: i <= Math.round(rating) ? 'star-on' : 'star-off' }, starSvg(size)));
  }
  return row;
}

function starsFraction(value, size = 18) {
  const pct = Math.max(0, Math.min(1, (Number(value) || 0) / 5)) * 100;
  const makeStars = () => Array.from({ length: 5 }, () => starSvg(size));
  const bg = h('span', { class: 'stars-bg' }, makeStars());
  const fg = h('span', { class: 'stars-fg', style: `width:${pct.toFixed(2)}%` }, h('span', { class: 'stars-row' }, makeStars()));
  return h('span', { class: 'stars', role: 'img', 'aria-label': `Средняя оценка ${fmtAvg(value)} из 5` }, bg, fg);
}

function emptyBlock(message, hint = null, compact = false) {
  return h(
    'div',
    { class: `empty-block${compact ? ' is-compact' : ''}` },
    h('div', { class: 'empty-ico' }, iconEmpty(compact ? 26 : 32)),
    h('p', {}, message),
    hint ? h('p', { class: 'empty-hint' }, hint) : null,
  );
}

function cardHead({ title, pills = [], sub = '', right = null }) {
  return h(
    'header',
    { class: 'card-head' },
    h(
      'div',
      { class: 'card-head-text' },
      h(
        'div',
        { class: 'card-title-row' },
        h('h2', {}, title),
        pills.filter(Boolean).map((p) => h('span', { class: `pill${p.tone ? ` pill--${p.tone}` : ''}`, title: p.title || null }, p.label)),
      ),
      sub ? h('p', { class: 'card-sub' }, sub) : null,
    ),
    right,
  );
}

// ---------------------------------------------------------------------------
// Тултип графиков
// ---------------------------------------------------------------------------

const tooltipEl = document.getElementById('tooltip');

function hideTooltip() {
  tooltipEl.hidden = true;
}

function showTooltip(content, clientX, clientY) {
  setChildren(tooltipEl, 
    h('div', { class: 'tt-title' }, content.title),
    ...content.rows.map((row) =>
      h(
        'div',
        { class: 'tt-row' },
        h('span', { class: `tt-dot${row.color ? '' : ' tt-dot--none'}`, style: row.color ? `background:${row.color}` : null }),
        h('span', { class: 'tt-label' }, row.label),
        h('span', { class: 'tt-value' }, row.value),
      ),
    ),
    content.note ? h('div', { class: 'tt-note' }, content.note) : null,
  );
  tooltipEl.hidden = false;
  const pad = 12;
  const gap = 16;
  const rect = tooltipEl.getBoundingClientRect();
  let left = clientX + gap;
  let top = clientY - rect.height - 12;
  if (left + rect.width + pad > window.innerWidth) left = clientX - rect.width - gap;
  if (left < pad) left = pad;
  if (top < pad) top = clientY + 18;
  if (top + rect.height + pad > window.innerHeight) top = Math.max(pad, window.innerHeight - rect.height - pad);
  tooltipEl.style.left = `${Math.round(left)}px`;
  tooltipEl.style.top = `${Math.round(top)}px`;
}

// ---------------------------------------------------------------------------
// Графики (SVG, рисуются в пикселях контейнера и перерисовываются при resize)
// ---------------------------------------------------------------------------

function niceScale(maxValue, ticksWanted = 4) {
  const maxV = Math.max(0, Number(maxValue) || 0);
  if (maxV <= 4) return { max: 4, ticks: [0, 1, 2, 3, 4] };
  const rawStep = maxV / ticksWanted;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  let stepNorm;
  if (norm <= 1) stepNorm = 1;
  else if (norm <= 2) stepNorm = 2;
  else if (norm <= 3) stepNorm = 3;
  else if (norm <= 5) stepNorm = 5;
  else stepNorm = 10;
  let step = stepNorm * mag;
  if (step >= 1) step = Math.max(1, Math.round(step));
  const max = Math.ceil(maxV / step - 1e-9) * step;
  const ticks = [];
  for (let v = 0; v <= max + step * 1e-6; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return { max, ticks };
}

function appendAxes(svg, { margin, plotW, plotH, scale }) {
  for (const tick of scale.ticks) {
    const y = margin.top + plotH - (tick / scale.max) * plotH;
    svg.append(
      s('line', { x1: margin.left, x2: margin.left + plotW, y1: y, y2: y, class: tick === 0 ? 'axis-line' : 'grid-line' }),
      s('text', { x: margin.left - 9, y, class: 'axis-label', 'text-anchor': 'end', 'dominant-baseline': 'middle' }, fmtInt(tick)),
    );
  }
}

function xTickIndices(n, maxLabels = 6) {
  if (n <= 1) return [0];
  const every = Math.max(1, Math.ceil(n / maxLabels));
  const indices = [];
  for (let i = n - 1; i >= 0; i -= every) indices.push(i);
  return indices.reverse();
}

function roundedTopPath(x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h));
  if (rr < 0.5) return `M${x} ${y}h${w}v${h}h${-w}Z`;
  return `M${x} ${y + h}V${y + rr}Q${x} ${y} ${x + rr} ${y}H${x + w - rr}Q${x + w} ${y} ${x + w} ${y + rr}V${y + h}Z`;
}

function buildBarChart({ points, getValue, tooltipFor, ariaLabel, width }) {
  const height = CHART_HEIGHT;
  const m = CHART_MARGIN;
  const plotW = Math.max(40, width - m.left - m.right);
  const plotH = height - m.top - m.bottom;
  const n = points.length;
  const values = points.map((p) => {
    const v = getValue(p);
    return v === null || v === undefined ? null : Number(v);
  });
  const maxVal = values.reduce((mx, v) => (v !== null && v > mx ? v : mx), 0);
  const scale = niceScale(maxVal);
  const slot = plotW / n;
  const barW = Math.max(1.5, Math.min(20, slot * 0.58));
  const svg = s('svg', { class: 'chart-svg', width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': ariaLabel });
  appendAxes(svg, { margin: m, plotW, plotH, scale });

  const band = s('rect', { class: 'hover-band', x: m.left, y: m.top, width: slot, height: plotH, rx: Math.min(6, slot / 2), visibility: 'hidden' });
  svg.append(band);

  values.forEach((v, i) => {
    const cx = m.left + slot * (i + 0.5);
    if (v === null) {
      const w = Math.max(2, Math.min(barW, 8));
      svg.append(s('rect', { x: cx - w / 2, y: m.top + plotH - 2, width: w, height: 2, rx: 1, class: 'bar-empty' }));
      return;
    }
    if (v <= 0) return;
    const barH = Math.max(2, (v / scale.max) * plotH);
    const x = cx - barW / 2;
    const y = m.top + plotH - barH;
    svg.append(s('path', { d: roundedTopPath(x, y, barW, barH, Math.min(4, barW / 2)), class: 'bar' }));
  });

  for (const i of xTickIndices(n, 6)) {
    svg.append(s('text', { x: m.left + slot * (i + 0.5), y: height - 8, class: 'x-label', 'text-anchor': 'middle' }, points[i].label));
  }

  const overlay = s('rect', { x: m.left, y: m.top, width: plotW, height: plotH, fill: 'transparent', class: 'chart-overlay' });
  svg.append(overlay);
  let hoverIndex = -1;
  const onMove = (ev) => {
    const rect = svg.getBoundingClientRect();
    const px = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * width;
    const i = Math.max(0, Math.min(n - 1, Math.floor((px - m.left) / slot)));
    if (i !== hoverIndex) {
      hoverIndex = i;
      band.setAttribute('x', String(m.left + slot * i));
      band.setAttribute('visibility', 'visible');
    }
    showTooltip(tooltipFor(points[i], i), ev.clientX, ev.clientY);
  };
  overlay.addEventListener('pointermove', onMove);
  overlay.addEventListener('pointerdown', onMove);
  overlay.addEventListener('pointerleave', () => {
    hoverIndex = -1;
    band.setAttribute('visibility', 'hidden');
    hideTooltip();
  });
  return svg;
}

function buildLineChart({ points, series, tooltipFor, ariaLabel, width }) {
  const height = CHART_HEIGHT;
  const m = CHART_MARGIN;
  const plotW = Math.max(40, width - m.left - m.right);
  const plotH = height - m.top - m.bottom;
  const n = points.length;
  const seriesValues = series.map((sr) => points.map((p) => Number(sr.getValue(p)) || 0));
  const maxVal = seriesValues.reduce((mx, vals) => vals.reduce((m2, v) => (v > m2 ? v : m2), mx), 0);
  const scale = niceScale(maxVal);
  const xAt = (i) => (n === 1 ? m.left + plotW / 2 : m.left + (i / (n - 1)) * plotW);
  const yAt = (v) => m.top + plotH - (v / scale.max) * plotH;

  const svg = s('svg', { class: 'chart-svg', width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': ariaLabel });
  appendAxes(svg, { margin: m, plotW, plotH, scale });

  // Плоская полупрозрачная заливка под первым рядом (экспорты) — без градиентов.
  const first = seriesValues[0];
  if (n > 0) {
    let area = `M${xAt(0).toFixed(2)} ${(m.top + plotH).toFixed(2)}`;
    for (let i = 0; i < n; i++) area += `L${xAt(i).toFixed(2)} ${yAt(first[i]).toFixed(2)}`;
    area += `L${xAt(n - 1).toFixed(2)} ${(m.top + plotH).toFixed(2)}Z`;
    svg.append(s('path', { d: area, class: 'line-area' }));
  }

  seriesValues.forEach((vals, si) => {
    const sr = series[si];
    let d = '';
    for (let i = 0; i < n; i++) d += `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(2)} ${yAt(vals[i]).toFixed(2)}`;
    svg.append(s('path', { d, class: `line ${sr.className}` }));
  });

  if (n <= 14) {
    seriesValues.forEach((vals, si) => {
      const sr = series[si];
      for (let i = 0; i < n; i++) {
        if (vals[i] > 0) svg.append(s('circle', { cx: xAt(i), cy: yAt(vals[i]), r: 3, class: sr.dotClass }));
      }
    });
  }

  for (const i of xTickIndices(n, 6)) {
    svg.append(s('text', { x: xAt(i), y: height - 8, class: 'x-label', 'text-anchor': 'middle' }, points[i].label));
  }

  const crosshair = s('line', { class: 'crosshair', x1: 0, x2: 0, y1: m.top, y2: m.top + plotH, visibility: 'hidden' });
  svg.append(crosshair);
  const hoverDots = series.map((sr) => {
    const dot = s('circle', { r: 4.5, cx: 0, cy: 0, fill: sr.color, stroke: COLORS.panel, 'stroke-width': 2, visibility: 'hidden' });
    svg.append(dot);
    return dot;
  });

  const overlay = s('rect', { x: m.left, y: m.top, width: plotW, height: plotH, fill: 'transparent', class: 'chart-overlay' });
  svg.append(overlay);
  let hoverIndex = -1;
  const onMove = (ev) => {
    const rect = svg.getBoundingClientRect();
    const px = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * width;
    let i;
    if (n === 1) i = 0;
    else i = Math.round(((px - m.left) / plotW) * (n - 1));
    i = Math.max(0, Math.min(n - 1, i));
    if (i !== hoverIndex) {
      hoverIndex = i;
      const x = xAt(i);
      crosshair.setAttribute('x1', String(x));
      crosshair.setAttribute('x2', String(x));
      crosshair.setAttribute('visibility', 'visible');
      hoverDots.forEach((dot, si) => {
        dot.setAttribute('cx', String(x));
        dot.setAttribute('cy', String(yAt(seriesValues[si][i])));
        dot.setAttribute('visibility', 'visible');
      });
    }
    showTooltip(tooltipFor(points[i], i), ev.clientX, ev.clientY);
  };
  overlay.addEventListener('pointermove', onMove);
  overlay.addEventListener('pointerdown', onMove);
  overlay.addEventListener('pointerleave', () => {
    hoverIndex = -1;
    crosshair.setAttribute('visibility', 'hidden');
    hoverDots.forEach((dot) => dot.setAttribute('visibility', 'hidden'));
    hideTooltip();
  });
  return svg;
}

function mountChart(container, build) {
  let raf = 0;
  let lastWidth = 0;
  const render = () => {
    const width = Math.max(260, Math.floor(container.clientWidth || 560));
    lastWidth = width;
    hideTooltip();
    setChildren(container, build(width));
  };
  render();
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => {
      const width = Math.floor(container.clientWidth || 0);
      if (!width || Math.abs(width - lastWidth) < 2) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(render);
    });
    ro.observe(container);
    state.chartCleanup.push(() => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    });
  }
}

// ---------------------------------------------------------------------------
// Состояние
// ---------------------------------------------------------------------------

const state = {
  period: DEFAULT_PERIOD,
  data: null,
  loading: false,
  chartCleanup: [],
};

function isDbEmpty(data) {
  return data.audience.totalInstalls === 0 && data.ratings.allTime.count === 0 && data.usage.events === 0;
}

/** Тексты пустых состояний: для пустой базы и для пустого периода. */
function emptyArgs(dbEmpty, hintWhenHasData = 'Выберите период подольше или отправьте тестовые события.') {
  if (dbEmpty) return ['Пока нет данных', 'Запустите приложение с включённой аналитикой или отправьте тестовые события.'];
  return [PERIOD_EMPTY_TEXT, hintWhenHasData];
}

function cleanupCharts() {
  for (const fn of state.chartCleanup.splice(0)) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
  hideTooltip();
}

// ---------------------------------------------------------------------------
// Шапка, баннеры
// ---------------------------------------------------------------------------

function renderMeta(data) {
  document.getElementById('updated').textContent = `Обновлено в ${formatLocalTime(data.generatedAt)}`;
  document.getElementById('period-range').textContent = formatPeriodRange(data.period);
}

function renderEmptyBanner(dbEmpty) {
  const banner = document.getElementById('empty-banner');
  if (!dbEmpty) {
    banner.hidden = true;
    setChildren(banner);
    return;
  }
  banner.hidden = false;
  setChildren(banner, 
    h('div', { class: 'empty-banner-icon' }, iconEmpty(28)),
    h(
      'div',
      {},
      h('h2', {}, 'Пока нет данных'),
      h('p', {}, `${EMPTY_TEXT}.`),
      h(
        'div',
        { class: 'empty-banner-hints' },
        h('span', {}, 'Демо-данные: ', h('code', {}, 'node analytics/seed.mjs')),
        h('span', {}, 'События: ', h('code', {}, 'POST /v1/events')),
        h('span', {}, 'Оценки: ', h('code', {}, 'POST /v1/ratings')),
      ),
    ),
  );
}

function showError(message) {
  const el = document.getElementById('error-banner');
  el.hidden = false;
  setChildren(el, 
    h('span', {}, `Не удалось загрузить статистику: ${message}. Проверьте, что сервер запущен.`),
    h('button', { type: 'button', onClick: () => load(state.period) }, 'Повторить'),
  );
}

function hideError() {
  const el = document.getElementById('error-banner');
  el.hidden = true;
  setChildren(el);
}

// ---------------------------------------------------------------------------
// KPI
// ---------------------------------------------------------------------------

function topEntries(map, limit = 2) {
  return Object.entries(map || {})
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit);
}

function renderKpis(data) {
  const container = document.getElementById('kpis');
  const phrase = periodPhraseFor(data);
  const u = data.usage;
  const topFormats = topEntries(u.exportsByFormat, 2)
    .map(([key, value]) => `${FORMAT_LABELS[key] || key} ${fmtInt(value)}`)
    .join(' · ');

  const cards = [
    {
      label: 'Активны сейчас',
      value: fmtInt(data.active.now),
      sub: `за последние ${data.active.windowMinutes} мин`,
      live: true,
    },
    { label: 'Активны за 24 ч', value: fmtInt(data.active.day), sub: 'установок с событиями' },
    { label: 'За 7 дней', value: fmtInt(data.active.week), sub: 'активных установок' },
    { label: 'За 30 дней', value: fmtInt(data.active.month), sub: 'активных установок' },
    { label: 'Всего установок', value: fmtInt(data.audience.totalInstalls), sub: 'в реестре за 24 месяца' },
    { label: 'Новые за период', value: fmtInt(data.audience.newInstalls), sub: phrase },
    { label: 'Возвращающиеся', value: fmtInt(data.audience.returningInstalls), sub: 'пришли до начала периода' },
    {
      label: 'Проектов создано',
      value: fmtInt(u.projectsCreated),
      sub: u.approximate ? `${phrase} · по агрегатам` : phrase,
    },
    {
      label: 'Экспортов',
      value: fmtInt(u.exportsTotal),
      sub: topFormats || 'экспортов за период нет',
    },
    {
      label: 'Средняя оценка',
      value: data.ratings.count ? fmtAvg(data.ratings.average) : '—',
      sub: data.ratings.count
        ? `${fmtInt(data.ratings.count)} ${plural(data.ratings.count, ['оценка', 'оценки', 'оценок'])} ${phrase}`
        : 'нет оценок за период',
      star: data.ratings.count > 0,
    },
  ];

  setChildren(container, 
    ...cards.map((card) =>
      h(
        'article',
        { class: `kpi${card.live ? ' kpi--live' : ''}` },
        h('div', { class: 'kpi-label' }, card.live ? h('span', { class: 'live-dot', 'aria-hidden': 'true' }) : null, card.label),
        h('div', { class: 'kpi-value' }, card.value, card.star ? h('span', { class: 'kpi-star' }, starSvg(20)) : null),
        h('div', { class: 'kpi-sub' }, card.sub),
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// Графики
// ---------------------------------------------------------------------------

function renderCharts(data, dbEmpty) {
  const granularity = granularityFor(data.period.id);
  const points = data.timeseries || [];
  const [emptyMessage, emptyHint] = emptyArgs(dbEmpty);

  // --- Активность ---
  const actCard = document.getElementById('chart-activity-card');
  const activeValues = points.map((p) => p.activeInstalls);
  const hasNulls = activeValues.some((v) => v === null);
  const maxActive = activeValues.reduce((mx, v) => (typeof v === 'number' && v > mx ? v : mx), 0);
  const hasActivity = activeValues.some((v) => typeof v === 'number' && v > 0);
  const actLegend = h(
    'div',
    { class: 'chart-legend' },
    h('span', { class: 'legend-item' }, h('span', { class: 'legend-dot legend-dot--lime' }), 'Активные установки'),
    hasNulls ? h('span', { class: 'legend-item' }, h('span', { class: 'legend-dot legend-dot--empty' }), 'нет сырых событий') : null,
  );
  setChildren(actCard, 
    cardHead({
      title: 'Активность',
      pills: [{ label: periodPhraseFor(data), tone: 'accent' }],
      sub: `Уникальные установки ${granularityPhrase(granularity)}${hasActivity ? ` · пик ${fmtInt(maxActive)}` : ''}`,
      right: actLegend,
    }),
    h('div', { class: 'chart' }),
    hasNulls
      ? h(
          'p',
          { class: 'chart-footnote' },
          'Столбцы-«нет данных» — дни старше 90-дневного срока хранения сырых событий: уникальные установки за них не восстановить. Открытия, проекты и экспорты за весь период — на соседнем графике.',
        )
      : null,
  );
  const actChartEl = actCard.querySelector('.chart');
  if (!points.length || !hasActivity) {
    const message = !dbEmpty && hasNulls ? 'За последние 90 дней активности не было' : emptyMessage;
    setChildren(actChartEl, emptyBlock(message, emptyHint));
  } else {
    const tooltipFor = (p) => {
      const rows = [];
      if (p.activeInstalls === null) rows.push({ label: 'Активные установки', value: 'нет данных' });
      else rows.push({ label: 'Активные установки', value: fmtInt(p.activeInstalls), color: COLORS.lime });
      rows.push({ label: 'Открытия приложения', value: fmtInt(p.appOpens) });
      rows.push({ label: 'Сессии', value: fmtInt(p.sessions) });
      rows.push({ label: 'Новые установки', value: fmtInt(p.newInstalls) });
      return {
        title: bucketTitle(p, granularity),
        rows,
        note: p.activeInstalls === null ? 'Сырые события этого дня старше 90 дней и удалены.' : null,
      };
    };
    const lastPoint = points[points.length - 1];
    const ariaLabel = `График активных установок ${granularityPhrase(granularity)}: пик ${maxActive}, последнее значение ${lastPoint?.activeInstalls ?? 'нет данных'}`;
    mountChart(actChartEl, (width) =>
      buildBarChart({
        points,
        width,
        getValue: (p) => p.activeInstalls,
        tooltipFor,
        ariaLabel,
      }),
    );
  }

  // --- Проекты и экспорты ---
  const outCard = document.getElementById('chart-output-card');
  const series = [
    { key: 'exports', name: 'Экспорты', className: 'line--exports', dotClass: 'dot-exports', color: COLORS.lime, getValue: (p) => p.exports },
    { key: 'projectsCreated', name: 'Проекты', className: 'line--projects', dotClass: 'dot-projects', color: COLORS.coral, getValue: (p) => p.projectsCreated },
  ];
  const sumExports = points.reduce((sum, p) => sum + (Number(p.exports) || 0), 0);
  const sumProjects = points.reduce((sum, p) => sum + (Number(p.projectsCreated) || 0), 0);
  const hasOutput = sumExports > 0 || sumProjects > 0;
  const outLegend = h(
    'div',
    { class: 'chart-legend' },
    h('span', { class: 'legend-item' }, h('span', { class: 'legend-dot legend-dot--lime' }), 'Экспорты ', h('span', { class: 'legend-value' }, fmtInt(data.usage.exportsTotal))),
    h('span', { class: 'legend-item' }, h('span', { class: 'legend-dot legend-dot--coral' }), 'Проекты ', h('span', { class: 'legend-value' }, fmtInt(data.usage.projectsCreated))),
  );
  setChildren(outCard, 
    cardHead({
      title: 'Проекты и экспорты',
      pills: [],
      sub: data.usage.approximate
        ? `${granularity === 'month' ? 'По месячным агрегатам' : 'По дневным агрегатам'} · приблизительно на границах периода`
        : `Созданные проекты и успешные экспорты ${granularityPhrase(granularity)}`,
      right: outLegend,
    }),
    h('div', { class: 'chart' }),
  );
  const outChartEl = outCard.querySelector('.chart');
  if (!points.length || !hasOutput) {
    setChildren(outChartEl, emptyBlock(emptyMessage, emptyHint));
  } else {
    const tooltipFor = (p) => ({
      title: bucketTitle(p, granularity),
      rows: [
        { label: 'Экспорты', value: fmtInt(p.exports), color: COLORS.lime },
        { label: 'Проекты', value: fmtInt(p.projectsCreated), color: COLORS.coral },
        { label: 'Открытия приложения', value: fmtInt(p.appOpens) },
      ],
    });
    const ariaLabel = `График проектов и экспортов ${granularityPhrase(granularity)}: всего экспортов ${sumExports}, проектов ${sumProjects}`;
    mountChart(outChartEl, (width) => buildLineChart({ points, series, width, tooltipFor, ariaLabel }));
  }
}

// ---------------------------------------------------------------------------
// Списки и использование
// ---------------------------------------------------------------------------

function rankList(items, labelFn, { limit = 8, className = '' } = {}) {
  const shown = items.slice(0, limit);
  const max = Math.max(1, ...shown.map(([, value]) => value));
  const ul = h('ul', { class: `rank-list${className ? ` ${className}` : ''}` });
  shown.forEach(([key, value], index) => {
    const widthPct = Math.max(3, Math.round((value / max) * 100));
    const label = labelFn(key);
    ul.append(
      h(
        'li',
        { class: `rank-row${index === 0 ? ' is-top' : ''}` },
        h('span', { class: 'rank-name', title: label }, label),
        h('span', { class: 'rank-value' }, fmtInt(value)),
        h('span', { class: 'rank-bar' }, h('span', { class: 'rank-bar-fill', style: `width:${widthPct}%` })),
      ),
    );
  });
  return ul;
}

function sumValues(map) {
  return Object.values(map || {}).reduce((sum, value) => sum + (Number(value) || 0), 0);
}

function renderUsage(data, dbEmpty) {
  const card = document.getElementById('usage-card');
  const u = data.usage;
  const head = cardHead({
    title: 'Использование',
    pills: [
      { label: periodPhraseFor(data), tone: 'accent' },
      u.approximate ? { label: '≈ по агрегатам', tone: 'warn', title: data.meta.notes.usage } : null,
    ],
    sub: `Сессий: ${fmtInt(u.sessions)} · активное время: ${fmtDuration(u.activeSeconds)} · открытий: ${fmtInt(u.appOpens)}`,
  });

  if (!u.events) {
    setChildren(card, 
      head,
      emptyBlock(...emptyArgs(dbEmpty)),
    );
    return;
  }

  const topFormats = topEntries(u.exportsByFormat, 2)
    .map(([key, value]) => `${FORMAT_LABELS[key] || key} ${fmtInt(value)}`)
    .join(' · ');
  const topSources = topEntries(u.projectSources, 2)
    .map(([key, value]) => `${SOURCE_LABELS[key] || key} ${fmtInt(value)}`)
    .join(' · ');
  const liveSources = topEntries(u.liveImportsBySource, 2)
    .map(([key, value]) => `${LIVE_SOURCE_LABELS[key] || key} ${fmtInt(value)}`)
    .join(' · ');
  const topFill = topEntries(u.cropFills, 1)[0];
  const fillShare = topFill && u.cropUsed ? ` · ${Math.round((topFill[1] / u.cropUsed) * 100)}%` : '';

  const stats = [
    { label: 'Проекты', value: fmtInt(u.projectsCreated), sub: topSources || 'создано за период' },
    { label: 'Экспорты', value: fmtInt(u.exportsTotal), sub: topFormats || 'экспортов нет' },
    {
      label: 'Движение',
      value: fmtInt(u.motionEnabled),
      sub: u.motionInstalls === null ? 'включений за период' : `включений · ${fmtInt(u.motionInstalls)} устан.`,
    },
    { label: 'Live Photo', value: fmtInt(u.liveImports), sub: liveSources || 'импортов нет' },
    { label: 'Кадрирование', value: fmtInt(u.cropUsed), sub: topFill ? `${FILL_LABELS[topFill[0]] || topFill[0]}${fillShare}` : 'использований нет' },
    { label: 'Запрос оценки', value: fmtInt(u.ratingShown), sub: `отклонено: ${fmtInt(u.ratingDismissed)}` },
  ];

  const statGrid = h(
    'div',
    { class: 'stat-grid' },
    stats.map((st) =>
      h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, st.label), h('div', { class: 'stat-value' }, st.value), h('div', { class: 'stat-sub', title: st.sub }, st.sub)),
    ),
  );

  const presetItems = Object.entries(u.presets || {});
  const shapeItems = Object.entries(u.shapes || {});
  const exportItems = Object.entries(u.exportsByFormat || {});
  const featureItems = Object.entries(u.featureUsage || {});

  const columns = h(
    'div',
    { class: 'rank-grid' },
    h(
      'div',
      { class: 'rank-col' },
      h('div', { class: 'col-title' }, h('h3', {}, 'Пресеты'), h('span', {}, `${fmtInt(u.presetApplied)} примен.`)),
      presetItems.length ? rankList(presetItems, (key) => PRESET_LABELS[key] || key) : h('p', { class: 'muted-note' }, 'Нет данных за период'),
    ),
    h(
      'div',
      { class: 'rank-col' },
      h('div', { class: 'col-title' }, h('h3', {}, 'Формы'), h('span', {}, `${fmtInt(sumValues(u.shapes))} использований`)),
      shapeItems.length ? rankList(shapeItems, (key) => SHAPE_LABELS[key] || key) : h('p', { class: 'muted-note' }, 'Нет данных за период'),
    ),
    h(
      'div',
      { class: 'rank-col' },
      h('div', { class: 'col-title' }, h('h3', {}, 'Экспорт по форматам'), h('span', {}, `${fmtInt(u.exportsTotal)} экспортов`)),
      exportItems.length ? rankList(exportItems, (key) => FORMAT_LABELS[key] || key) : h('p', { class: 'muted-note' }, 'Экспортов за период нет'),
    ),
  );

  const featuresBlock = h(
    'div',
    { class: 'features-block' },
    h('div', { class: 'col-title' }, h('h3', {}, 'Фичи'), h('span', {}, `${fmtInt(sumValues(u.featureUsage))} использований`)),
    featureItems.length
      ? rankList(featureItems, (key) => FEATURE_LABELS[key] || key, { limit: 10, className: 'feature-grid' })
      : h('p', { class: 'muted-note' }, 'Нет данных за период'),
  );

  setChildren(card, head, statGrid, columns, featuresBlock);
}

function renderPlatforms(data, dbEmpty) {
  const card = document.getElementById('platforms-card');
  const head = cardHead({
    title: 'Платформы и версии',
    pills: [{ label: 'приблизительно', tone: 'warn', title: data.meta.notes.breakdowns }],
    sub: 'Активные за период установки · платформа и версия — последние известные',
  });
  const activeTotal = data.active.activeInPeriod;
  const platformEntries = Object.entries(data.platforms || {});
  if (activeTotal === 0 || platformEntries.length === 0) {
    setChildren(card, 
      head,
      emptyBlock(...emptyArgs(dbEmpty, 'Выберите период подольше.')),
    );
    return;
  }

  const platformTotal = platformEntries.reduce((sum, [, value]) => sum + value, 0) || 1;
  const stackBar = h(
    'div',
    { class: 'stack-bar', role: 'img', 'aria-label': `Распределение платформ: ${platformEntries.map(([k, v]) => `${platformLabel(k)} ${v}`).join(', ')}` },
    platformEntries.map(([key, value], index) =>
      h('span', { class: 'stack-seg', style: `flex:${value} 1 0;background:${platformColor(key, index)}`, title: `${platformLabel(key)}: ${fmtInt(value)}` }),
    ),
  );
  const platformLegend = h(
    'ul',
    { class: 'legend-list' },
    platformEntries.map(([key, value], index) =>
      h(
        'li',
        { class: 'legend-row' },
        h('span', { class: 'dot', style: `background:${platformColor(key, index)}` }),
        h('span', { class: 'name' }, platformLabel(key)),
        h('span', { class: 'count' }, fmtInt(value)),
        h('span', { class: 'share' }, `${Math.round((value / platformTotal) * 100)}%`),
      ),
    ),
  );

  const versionEntries = Object.entries(data.versions || {});
  const versionsBlock = [
    h('div', { class: 'subhead' }, h('h3', {}, 'Версии'), h('span', {}, `${fmtInt(versionEntries.length)} ${plural(versionEntries.length, ['версия', 'версии', 'версий'])}`)),
    versionEntries.length
      ? rankList(versionEntries, (key) => (key === 'unknown' ? 'Неизвестно' : `v${key}`), { limit: 8 })
      : h('p', { class: 'muted-note' }, 'Версии не переданы'),
    versionEntries.length > 8 ? h('p', { class: 'more-note' }, `Ещё ${versionEntries.length - 8} — в API /api/overview`) : null,
  ];

  setChildren(card, head, stackBar, platformLegend, ...versionsBlock, h('p', { class: 'card-note' }, data.meta.notes.breakdowns));
}

function renderGeography(data, dbEmpty) {
  const card = document.getElementById('geo-card');
  const head = cardHead({
    title: 'География',
    pills: [{ label: 'приблизительно', tone: 'warn', title: data.meta.notes.geography }],
    sub: data.meta.notes.geography,
  });
  if (!data.timezones || data.timezones.length === 0) {
    setChildren(card, 
      head,
      emptyBlock(...emptyArgs(dbEmpty, 'Выберите период подольше.')),
    );
    return;
  }

  const regionLabels = Object.fromEntries((data.regions || []).map((r) => [r.id, r.label]));
  const regionsCol = h(
    'div',
    { class: 'geo-col' },
    h('div', { class: 'col-title' }, h('h3', {}, 'Регионы'), h('span', {}, `${fmtInt(data.active.activeInPeriod)} устан.`)),
    rankList(
      (data.regions || []).map((r) => [r.id, r.installs]),
      (id) => regionLabels[id] || id,
      { limit: 8 },
    ),
  );

  const tzAll = data.timezones;
  const tzShown = tzAll.slice(0, 8);
  const maxTz = Math.max(1, ...tzAll.map((row) => row.installs));
  const tzCol = h(
    'div',
    { class: 'geo-col' },
    h('div', { class: 'col-title' }, h('h3', {}, 'Часовые пояса'), h('span', {}, `топ ${tzShown.length} из ${tzAll.length}`)),
    h(
      'div',
      { class: 'tz-list' },
      tzShown.map((row) => {
        const widthPct = Math.max(4, Math.round((row.installs / maxTz) * 100));
        return h(
          'div',
          { class: 'tz-row' },
          h('span', { class: 'tz-name', title: row.tz }, row.tz === 'unknown' ? 'Неизвестный пояс' : row.tz),
          h('span', { class: 'tz-value' }, fmtInt(row.installs)),
          h(
            'div',
            { class: 'tz-region' },
            h('span', {}, regionLabels[row.region] || row.region),
            h('span', { class: 'rank-bar', style: 'height:4px' }, h('span', { class: 'rank-bar-fill', style: `width:${widthPct}%` })),
          ),
        );
      }),
    ),
    tzAll.length > tzShown.length ? h('p', { class: 'more-note' }, `Ещё ${tzAll.length - tzShown.length} ${plural(tzAll.length - tzShown.length, ['пояс', 'пояса', 'поясов'])} — в API /api/overview`) : null,
  );

  setChildren(card, head, h('div', { class: 'geo-grid' }, regionsCol, tzCol));
}

function renderRetention(data) {
  const card = document.getElementById('retention-card');
  const ret = data.audience.retention;
  const head = cardHead({
    title: 'Удержание',
    pills: [{ label: 'оценочно', tone: 'warn', title: ret.note }],
    sub: 'Доля вернувшихся установок из когорты',
  });
  const defs = [
    { key: 'd1', label: 'D1', hint: '1 день', title: 'Вернулись через 1 день или позже' },
    { key: 'd7', label: 'D7', hint: '7 дней', title: 'Вернулись через 7 дней или позже' },
    { key: 'd30', label: 'D30', hint: '30 дней', title: 'Вернулись через 30 дней или позже' },
  ];
  const tiles = defs.map(({ key, label, hint, title }) => {
    const r = ret[key] || { rate: null, retained: 0, cohort: 0 };
    const widthPct = r.rate === null ? 0 : Math.max(0, Math.min(100, Math.round(r.rate * 100)));
    return h(
      'div',
      { class: 'ret-tile', title },
      h('div', { class: 'ret-label' }, label, h('small', {}, hint)),
      h('div', { class: 'ret-value' }, r.rate === null ? '—' : fmtShare(r.rate)),
      h('div', { class: 'ret-bar' }, h('span', { class: 'ret-bar-fill', style: `width:${widthPct}%` })),
      h('div', { class: 'ret-sub', title: 'Вернулось установок из когорты' }, r.cohort ? `${fmtInt(r.retained)} из ${fmtInt(r.cohort)}` : 'когорта пуста'),
    );
  });
  setChildren(
    card,
    head,
    h('div', { class: 'ret-grid' }, tiles),
    h(
      'p',
      { class: 'card-note', title: ret.note },
      'Оценочно: доля установок из когорты (новые установки в периоде, сдвинутом на N дней назад), вернувшихся через N дней или позже — по lastSeen.',
    ),
  );
}

// ---------------------------------------------------------------------------
// Оценки и отзывы
// ---------------------------------------------------------------------------

function reviewCard(review) {
  const hasText = typeof review.review === 'string' && review.review.trim().length > 0;
  return h(
    'article',
    { class: 'review' },
    h(
      'div',
      { class: 'review-top' },
      h('span', { class: 'stars', role: 'img', 'aria-label': `Оценка ${review.rating} из 5` }, starsRow(review.rating, 13)),
      h('span', { class: 'review-date' }, formatDayUtc(review.ts)),
    ),
    h('p', { class: `review-text${hasText ? '' : ' is-empty'}` }, hasText ? review.review : 'Без текста — только оценка'),
    h(
      'div',
      { class: 'review-meta' },
      review.version ? h('span', { class: 'chip' }, `v${review.version}`) : null,
      review.platform ? h('span', { class: 'chip' }, platformLabel(review.platform)) : null,
    ),
  );
}

function renderRatings(data, dbEmpty) {
  const card = document.getElementById('ratings-card');
  const r = data.ratings;
  const phrase = periodPhraseFor(data);
  const head = cardHead({
    title: 'Оценки и отзывы',
    pills: [{ label: phrase, tone: 'accent' }],
    sub: 'Только по явному действию пользователя — отправка оценки или отзыва',
  });

  if (!r.count) {
    let args;
    if (dbEmpty) args = emptyArgs(true);
    else if (r.hasAny) args = [PERIOD_EMPTY_TEXT, 'За всё время оценки есть — переключите период подольше.'];
    else args = [PERIOD_EMPTY_TEXT, 'Оценки появятся, когда пользователи отправят их из приложения.'];
    setChildren(card, head, emptyBlock(...args));
    return;
  }

  const distribution = r.distribution || {};
  const distRows = [5, 4, 3, 2, 1].map((star) => {
    const count = Number(distribution[String(star)] ?? distribution[star] ?? 0);
    const pct = r.count ? Math.round((count / r.count) * 100) : 0;
    return h(
      'div',
      { class: 'dist-row' },
      h('span', { class: 'dist-label' }, String(star), starSvg(10)),
      h('div', { class: 'dist-track' }, h('span', { class: 'dist-fill', style: `width:${pct}%` })),
      h('span', { class: 'dist-count' }, fmtInt(count)),
    );
  });

  const all = r.allTime || { average: null, count: 0 };
  const summary = h(
    'div',
    { class: 'rating-summary' },
    h(
      'div',
      { class: 'rating-hero' },
      h('div', { class: 'rating-average' }, fmtAvg(r.average)),
      h(
        'div',
        { class: 'rating-hero-side' },
        starsFraction(r.average, 18),
        h('div', { class: 'rating-count' }, `${fmtInt(r.count)} ${plural(r.count, ['оценка', 'оценки', 'оценок'])} ${phrase}`),
      ),
    ),
    h(
      'div',
      { class: 'rating-meta' },
      'За всё время: ',
      h('strong', {}, fmtAvg(all.average)),
      h('span', { class: 'muted' }, ` · ${fmtInt(all.count)} ${plural(all.count, ['оценка', 'оценки', 'оценок'])}`),
    ),
    h('div', { class: 'dist' }, distRows),
  );

  const recent = r.recent || [];
  const reviewsCol = h(
    'div',
    { class: 'reviews-col' },
    h(
      'div',
      { class: 'reviews-head' },
      h('h3', {}, 'Последние оценки и отзывы'),
      h('span', {}, recent.length ? `показано ${recent.length} из ${fmtInt(r.count)}` : ''),
    ),
    recent.length
      ? h('div', { class: 'reviews' }, recent.map(reviewCard))
      : emptyBlock('За выбранный период отзывов нет', null, true),
  );

  setChildren(card, head, h('div', { class: 'ratings-grid' }, summary, reviewsCol));
}

// ---------------------------------------------------------------------------
// Загрузка и инициализация
// ---------------------------------------------------------------------------

function renderApp() {
  const data = state.data;
  if (!data) return;
  cleanupCharts();
  document.getElementById('loading').hidden = true;
  renderMeta(data);
  const dbEmpty = isDbEmpty(data);
  renderEmptyBanner(dbEmpty);
  renderKpis(data);
  renderCharts(data, dbEmpty);
  renderUsage(data, dbEmpty);
  renderPlatforms(data, dbEmpty);
  renderGeography(data, dbEmpty);
  renderRetention(data);
  renderRatings(data, dbEmpty);
}

let requestSeq = 0;

async function load(period = state.period) {
  const seq = ++requestSeq;
  state.loading = true;
  const refreshBtn = document.getElementById('refresh');
  const mainEl = document.getElementById('main');
  refreshBtn.classList.add('is-loading');
  refreshBtn.disabled = true;
  refreshBtn.setAttribute('aria-busy', 'true');
  mainEl.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch(`/api/overview?period=${encodeURIComponent(period)}`, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const reason = payload && payload.error ? payload.error : `сервер ответил ${response.status}`;
      throw new Error(reason);
    }
    if (seq !== requestSeq) return;
    state.data = payload;
    hideError();
    renderApp();
  } catch (err) {
    if (seq !== requestSeq) return;
    document.getElementById('loading').hidden = true;
    showError(err && err.message ? err.message : 'неизвестная ошибка');
  } finally {
    if (seq === requestSeq) {
      state.loading = false;
      refreshBtn.classList.remove('is-loading');
      refreshBtn.disabled = false;
      refreshBtn.removeAttribute('aria-busy');
      mainEl.removeAttribute('aria-busy');
    }
  }
}

function setActivePeriodButton(period) {
  document.querySelectorAll('#periods button').forEach((btn) => {
    btn.setAttribute('aria-pressed', btn.dataset.period === period ? 'true' : 'false');
  });
}

function setPeriod(period, { updateHash = true } = {}) {
  if (!PERIOD_IDS.includes(period)) period = DEFAULT_PERIOD;
  state.period = period;
  setActivePeriodButton(period);
  if (updateHash) {
    const hash = `#period=${period}`;
    if (location.hash !== hash) history.replaceState(null, '', hash);
  }
  load(period);
}

function readPeriodFromHash() {
  const raw = location.hash.replace(/^#/, '');
  const value = new URLSearchParams(raw).get('period');
  return PERIOD_IDS.includes(value) ? value : DEFAULT_PERIOD;
}

function init() {
  document.getElementById('periods').addEventListener('click', (ev) => {
    const btn = ev.target instanceof Element ? ev.target.closest('button[data-period]') : null;
    if (!btn) return;
    setPeriod(btn.dataset.period);
  });
  document.getElementById('refresh').addEventListener('click', () => load(state.period));
  window.addEventListener('hashchange', () => {
    const period = readPeriodFromHash();
    if (period !== state.period) setPeriod(period, { updateHash: false });
  });
  state.period = readPeriodFromHash();
  setActivePeriodButton(state.period);
  load(state.period);
}

init();
