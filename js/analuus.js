/* Kauge 32 · Analüüs (analuus.html) – lehe põhiskript.
 * Kasu jaotus (päike vs aku), kuude rahavoog ja aku kaod tulevad inverteri päevakokkuvõtetest (paevad.json); hinnadetsiilid
 * (Toomas Kärneri meetod) ja kellaaja kaardid 15-min ajaloost (analuus/AAAA-KK.json, töövoo uuenda-hinnad.yml samm 5c).
 * Lehe seaded (CONFIG) on HTML-is plokis <script type="text/plain" id="lehe-config"> (readPageConfig, js/common.js). Skript on
 * failis, sest turvapoliitika lubab ainult samalt saidilt laaditud skripte (README „Turvalisus“). Muutmisel suurenda ?v=.
 */
'use strict';

const CONFIG = readPageConfig();

const APP_VERSION = '1.0.0';
const QH = 0.25;   // veerandtund tundides

/* ==========================================================================
   2. Olek
   ========================================================================== */
const state = {
  loadedAt: 0,
  days: [],          // paevad.json kirjed (noData-ta), kuupäeva järgi
  firstDay: null,    // paevad.json meta.from (päikesepargi kasutuselevõtt), "AAAA-KK-PP"
  batteryKwh: null,  // paevad.json meta.batteryKwh (aku mahutavus)
  months: [],        // [{ kuu: "AAAA-KK", days: [analüüsikirje] }] analuus/AAAA-KK.json-ist (noData-ta)
  historyKeys: new Set(),   // kõik kuufailides olevad päevad (ka noData: töövoog on neid juba proovinud)
  errors: {},        // { days, history }: veateade
  generated: {},     // faili generatedAt (Date)
  charts: new Map(), // canvas.id -> Chart
  drawn: new Set(),  // kaardid, mis on vaates olnud (nende graafik joonistatakse/uuendatakse)
  kasuRange: 0,      // kasu jaotuse periood päevades (0 = kogu aeg)
  detsPeriod: 'all', // hinnadetsiilide periood: 'all' või "AAAA-KK"
  heatMetric: 'nihe',
  theme: 'auto',
  instant: false     // true = joonista ilma animatsioonita (teema vahetus)
};
const reducedMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

/* ==========================================================================
   3. Aeg ja vormindamine (ühised Tallinna aja funktsioonid on js/common.js-is)
   ========================================================================== */
/** Tallinna seinakella aeg UTC hetkeks (common.js getTallinnDayStart vajab seda). */
function tallinnLocalToUtc(year, month, day, hour = 0, minute = 0) {
  const wall = Date.UTC(year, month - 1, day, hour, minute, 0);
  let utc = wall - tallinnOffsetMs(new Date(wall));
  utc = wall - tallinnOffsetMs(new Date(utc));
  return new Date(utc);
}
function dayKey(date) {
  const p = getTallinnDateParts(date);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}
/** "AAAA-KK-PP" -> Tallinna päeva algus (Date). */
function dayStart(key) {
  const [y, m, d] = key.split('-').map(Number);
  return tallinnLocalToUtc(y, m, d);
}
const NF = {
  d0: unsignedZeroFormat({ maximumFractionDigits: 0, useGrouping: 'always' }),
  d1: unsignedZeroFormat({ minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: 'always' })
};
const monthLong = new Intl.DateTimeFormat('et-EE', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const monthShort = new Intl.DateTimeFormat('et-EE', { timeZone: 'UTC', month: 'short' });
const dateShort = new Intl.DateTimeFormat('et-EE', { timeZone: 'UTC', day: 'numeric', month: 'numeric', year: 'numeric' });
const dateTimeShort = new Intl.DateTimeFormat('et-EE', { timeZone: TIME_ZONE, day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const monthDate = kuu => new Date(Date.UTC(Number(kuu.slice(0, 4)), Number(kuu.slice(5, 7)) - 1, 1));
const keyDate = key => new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10))));
const fmtKwh = v => `${NF.d0.format(v)} kWh`;
const fmtEur = v => `${NF.d0.format(v)} €`;
const fmtCents = v => `${NF.d1.format(v)} s/kWh`;
const signed = (v, f) => (v > 0 ? '+' : v < 0 ? '−' : '') + f(Math.abs(v));
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pct = (a, b) => (b > 0 ? NF.d0.format(100 * a / b) : '—');

/* ==========================================================================
   4. Andmed
   ========================================================================== */
async function loadJson(file, cache = 'no-store') {
  const url = cache === 'no-store' ? `${file}?v=${Date.now()}` : file;
  const response = await Lukk.fetch(url, { cache });   // avab krüpteeritud faili (js/lukk.js)
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const json = await response.json();
  if (!json || json.success !== true || !json.data) throw new Error('success !== true või data puudub');
  return json;
}

function readDays(json) {
  const data = json.data;
  state.days = (Array.isArray(data.days) ? data.days : [])
    .filter(r => r && typeof r.paev === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.paev) && !r.noData)
    .sort((a, b) => (a.paev < b.paev ? -1 : 1));
  const meta = data.meta && typeof data.meta === 'object' ? data.meta : {};
  state.firstDay = typeof meta.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(meta.from) ? meta.from : (state.days[0] ? state.days[0].paev : null);
  state.batteryKwh = num(meta.batteryKwh) && meta.batteryKwh > 0 ? meta.batteryKwh : CONFIG.akuMahtKwh;
}

/** Kuud päikesepargi kasutuselevõtust tänaseni (kuufailide nimed). */
function monthKeys() {
  if (!state.firstDay) return [];
  const now = getTallinnDateParts(new Date());
  const out = [];
  let y = Number(state.firstDay.slice(0, 4));
  let m = Number(state.firstDay.slice(5, 7));
  while (y < now.year || (y === now.year && m <= now.month)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return out;
}

/** 15-min ajaloo kuufailid: lõppenud kuu fail ei muutu, seega brauseri vahemälu kinnitusega (no-cache: muutmata fail = 304). */
async function loadHistory() {
  const keys = monthKeys();
  const results = await Promise.allSettled(keys.map(k => loadJson(`${CONFIG.analuusiKaust}/${k}.json`, 'no-cache')));
  const months = [];
  const keys2 = new Set();
  let failed = 0;
  let generated = null;
  results.forEach((res, i) => {
    if (res.status === 'rejected') { failed++; console.error(`Analüüsifail ${keys[i]} ei laadinud:`, res.reason); return; }
    const json = res.value;
    if (!json) return;
    for (const r of Array.isArray(json.data.days) ? json.data.days : []) if (r && typeof r.paev === 'string') keys2.add(r.paev);
    const days = (Array.isArray(json.data.days) ? json.data.days : [])
      .filter(r => r && typeof r.paev === 'string' && !r.noData && Number.isInteger(r.n) && r.n > 0
        && ['hind', 'ost', 'tarb', 'laad', 'tyhj'].every(k => Array.isArray(r[k]) && r[k].length === r.n));
    months.push({ kuu: keys[i], days });
    const g = json.generatedAt ? new Date(json.generatedAt) : null;
    if (g && (!generated || g > generated)) generated = g;
  });
  state.months = months;
  state.historyKeys = keys2;
  state.generated.history = generated;
  state.errors.history = failed ? `${failed} kuu 15-min ajalugu ei õnnestunud laadida.` : null;
}

async function loadAll() {
  setStatus('Andmete laadimine…');
  try {
    const json = await loadJson(CONFIG.paevadeFail);
    if (!json) throw new Error('fail puudub');
    readDays(json);
    state.errors.days = null;
    state.generated.days = json.generatedAt ? new Date(json.generatedAt) : null;
  } catch (error) {
    console.error('Päevakokkuvõtete laadimine ebaõnnestus:', error);
    state.errors.days = 'Päevakokkuvõtteid (paevad.json) ei õnnestunud laadida.';
  }
  await loadHistory();
  state.loadedAt = Date.now();
  const parts = [];
  if (state.generated.days) parts.push(`päevad ${dateTimeShort.format(state.generated.days)}`);
  if (state.generated.history) parts.push(`15-min ajalugu ${dateTimeShort.format(state.generated.history)}`);
  setStatus(parts.length ? `Andmed: ${parts.join(' · ')}` : 'Andmeid ei õnnestunud laadida.');
  buildPeriodControl();
  for (const id of state.drawn) drawSection(id);
}

function setStatus(text) {
  const status = byId('status');
  if (status.textContent !== text) status.textContent = text;
}

/* ==========================================================================
   5. Arvutused
   ========================================================================== */
const EUR_FIELDS = ['loadEur', 'importEur', 'pvEur', 'batteryGainEur'];
const hasEuros = r => EUR_FIELDS.every(k => num(r[k]) != null);
const sumBy = (list, f) => list.reduce((s, r) => s + (num(typeof f === 'function' ? f(r) : r[f]) || 0), 0);

/** Kasu summad kirjetest (ainult päevad, millel on kõik eurod). value − paid = solar + battery + loss (loss ≤ 0: inverteri kaod
 *  ja aku laovaru muutus, mis rahavoogudesse ei jõua). */
function totals(recs) {
  const list = recs.filter(hasEuros);
  const value = sumBy(list, 'loadEur');
  const paid = sumBy(list, r => r.importEur - (num(r.exportEur) || 0));
  const solar = sumBy(list, 'pvEur');
  const battery = sumBy(list, 'batteryGainEur');
  const charge = sumBy(list, 'chargeKwh');
  const discharge = sumBy(list, 'dischargeKwh');
  const socKwh = sumBy(list, r => (num(r.socEnd) != null && num(r.socStart) != null ? (r.socEnd - r.socStart) / 100 * state.batteryKwh : 0));
  return {
    days: list.length, skipped: recs.length - list.length,
    value, paid, solar, battery, loss: value - paid - solar - battery,
    load: sumBy(list, 'loadKwh'), pv: sumBy(list, 'pvKwh'), imp: sumBy(list, 'importKwh'),
    charge, discharge, socKwh, chargeEur: sumBy(list, 'chargeEur'), dischargeEur: sumBy(list, 'dischargeEur'),
    batLoss: charge - discharge - socKwh
  };
}

function periodDays(range) {
  if (!range) return state.days;
  const from = dayKey(getTallinnDayStart(new Date(), -range));
  return state.days.filter(r => r.paev >= from);
}

/** Kuude read: summad ja poolik kuu (vähem andmetega päevi kui kuus või tänaseni). */
function monthRows() {
  const by = new Map();
  for (const r of state.days) {
    const k = r.paev.slice(0, 7);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  const today = dayKey(new Date());
  return [...by.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([kuu, recs]) => {
    const y = Number(kuu.slice(0, 4));
    const m = Number(kuu.slice(5, 7));
    const inMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const elapsed = today.slice(0, 7) === kuu ? Number(today.slice(8, 10)) - 1 : inMonth;
    const t = totals(recs);
    return Object.assign(t, { kuu, partial: t.days < Math.min(inMonth, elapsed) || elapsed < inMonth, inMonth });
  });
}

/** Ühe päeva veerandtunnid, kus on hinnatulp `price` ja kõik `need` väljad: [{ hind, mhind, ost, tarb, pv, myyk, laad, tyhj }]. */
function dayQuarters(rec, price, need) {
  const out = [];
  const val = (k, i) => (Array.isArray(rec[k]) ? num(rec[k][i]) : null);
  for (let i = 0; i < rec.n; i++) {
    const q = { hind: val('hind', i), mhind: val('mhind', i), ost: val('ost', i), tarb: val('tarb', i), pv: val('pv', i),
      myyk: val('myyk', i), laad: val('laad', i), tyhj: val('tyhj', i) };
    if (q[price] == null || need.some(k => q[k] == null)) continue;
    out.push(q);
  }
  return out;
}

const DEC_FIELDS = ['ost', 'tarb', 'pv', 'myyk', 'laad', 'tyhj'];

/** Hinnadetsiilid (Kärneri meetod): iga kuu veerandtunnid hinnatulba `price` järgi kümneks võrdse ajaga grupiks, valitud kuud
 *  kokku. Igas grupis kWh summad ja euroväärtus (iga veerandtund oma hinnaga), keskmine hind. */
function deciles(period, price, need) {
  const groups = Array.from({ length: 10 }, (_, i) => {
    const g = { nr: i + 1, n: 0, priceSum: 0 };
    for (const k of DEC_FIELDS) { g[k] = 0; g[`${k}Eur`] = 0; }
    return g;
  });
  let from = null;
  let to = null;
  let quarters = 0;
  for (const month of state.months) {
    if (period !== 'all' && month.kuu !== period) continue;
    const qs = month.days.flatMap(r => dayQuarters(r, price, need)).sort((a, b) => a[price] - b[price]);
    qs.forEach((q, i) => {
      const g = groups[Math.floor(i * 10 / qs.length)];
      g.n++;
      g.priceSum += q[price];
      for (const k of DEC_FIELDS) {
        const v = q[k] || 0;
        g[k] += v;
        g[`${k}Eur`] += v * q[price] / 100;
      }
    });
    quarters += qs.length;
    if (qs.length) {
      for (const d of month.days) {
        if (!from || d.paev < from) from = d.paev;
        if (!to || d.paev > to) to = d.paev;
      }
    }
  }
  if (!quarters) return null;
  for (const g of groups) g.price = g.n ? g.priceSum / g.n : null;
  const S = (key, pick = () => true) => groups.filter(pick).reduce((s, g) => s + g[key], 0);
  return { groups, quarters, from, to, S, cheap: g => g.nr <= 3, dear: g => g.nr >= 8 };
}

/** Kahe sarja vahe grupiti (Kärneri „Rohkem · Vähem“): rohkem = a > b, vähem = a < b; kWh ja euroväärtus. */
function areaParts(groups, a, b) {
  const more = groups.filter(g => g[a] - g[b] > 0);
  const less = groups.filter(g => g[a] - g[b] <= 0);
  const span = list => (list.length ? (list.length > 1 ? `D${list[0].nr}–D${list[list.length - 1].nr}` : `D${list[0].nr}`) : '');
  const sum = (list, f) => list.reduce((s, g) => s + f(g), 0);
  const part = (list, sign) => {
    const kwh = sign * sum(list, g => g[a] - g[b]);
    const eur = sign * sum(list, g => g[`${a}Eur`] - g[`${b}Eur`]);
    const peak = list.reduce((best, g) => (!best || Math.abs(g[a] - g[b]) > Math.abs(best[a] - best[b]) ? g : best), null);
    return { span: span(list), kwh, eur, price: kwh > 0 ? 100 * eur / kwh : null, peak,
      first: list.length ? list[0].nr : null, last: list.length ? list[list.length - 1].nr : null };
  };
  return { more: part(more, 1), less: part(less, -1) };
}

/** Päevad päikesepargi kasutuselevõtust eilseni, mille 15-min ajalugu puudub (töövoog laadib neid järk-järgult). */
function missingHistoryDays() {
  if (!state.firstDay) return 0;
  const have = state.historyKeys;
  const yesterday = dayKey(getTallinnDayStart(new Date(), -1));
  let missing = 0;
  for (let t = keyDate(state.firstDay).getTime(); ; t += DAY_MS) {
    const key = new Date(t).toISOString().slice(0, 10);
    if (key > yesterday) break;
    if (!have.has(key)) missing++;
  }
  return missing;
}

/** Tunni keskmised: rida (kuu või päev) × kellatund (Tallinna aeg) -> { kw: tarbimine, ostKw, nihe, hind }. */
function hourGrid(recs, rowOf) {
  const rows = new Map();
  for (const rec of recs) {
    const key = rowOf(rec);
    if (!rows.has(key)) rows.set(key, Array.from({ length: 24 }, () => ({ tarb: 0, tarbN: 0, ost: 0, both: 0, bothTarb: 0, hind: 0, hindN: 0 })));
    const cells = rows.get(key);
    const t0 = dayStart(rec.paev).getTime();
    for (let i = 0; i < rec.n; i++) {
      // Tavalisel päeval (96 veerandtundi) on kellatund i / 4; kellakeeramise päeval Tallinna aja järgi
      const hour = rec.n === 96 ? i >> 2 : getTallinnDateParts(new Date(t0 + i * 15 * MINUTE_MS)).hour;
      const c = cells[hour];
      const tarb = num(rec.tarb[i]);
      const ost = num(rec.ost[i]);
      const hind = num(rec.hind[i]);
      if (tarb != null) { c.tarb += tarb; c.tarbN++; }
      if (tarb != null && ost != null) { c.ost += ost; c.bothTarb += tarb; c.both++; }
      if (hind != null) { c.hind += hind; c.hindN++; }
    }
  }
  return [...rows.entries()].map(([key, cells]) => ({
    key,
    cells: cells.map(c => ({
      kw: c.tarbN ? c.tarb / (c.tarbN * QH) : null,
      ostKw: c.both ? c.ost / (c.both * QH) : null,
      tarbKw: c.both ? c.bothTarb / (c.both * QH) : null,
      nihe: c.both ? (c.ost - c.bothTarb) / (c.both * QH) : null,
      hind: c.hindN ? c.hind / c.hindN : null,
      days: c.tarbN / 4
    }))
  }));
}

/* ==========================================================================
   6. Chart.js-i seadistus ja ühised abifunktsioonid (nagu graafikute lehel)
   ========================================================================== */
let C = null;   // värvid tokenitest: chartTokens() (common.js) + lehe tuletised

function colors() {
  const t = chartTokens();
  const alpha = (color, a) => {
    const rgb = parseColor(color);
    return rgb ? `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})` : color;
  };
  return Object.assign(t, { alpha, surface: t.css('var(--surface)'), border: t.css('var(--border)') });
}

function setupChartDefaults() {
  if (typeof Chart === 'undefined') {
    for (const box of document.querySelectorAll('.chart-box')) {
      box.replaceChildren(el('p', { class: 'chart-box__fallback', text: 'Graafikut ei saanud laadida (Chart.js puudub).' }));
    }
    C = colors();
    return false;
  }
  C = colors();
  Chart.defaults.font.family = C.font;
  Chart.defaults.font.size = 12;
  Chart.defaults.color = C.muted;
  Chart.defaults.borderColor = C.hairline;
  return true;
}

const motion = () => !state.instant && !reducedMotion.matches;
const chartsOk = () => typeof Chart !== 'undefined';

function barAnimation(step = 22) {
  if (!motion()) return false;
  return { duration: 700, easing: 'easeOutQuart', delay: ctx => (ctx.type === 'data' && ctx.mode === 'default' ? ctx.dataIndex * step : 0) };
}

function tooltip(extra = {}) {
  const callbacks = Object.assign({
    labelPointStyle: ctx => ({ pointStyle: (ctx.dataset.type || ctx.chart.config.type) === 'line' ? 'line' : 'rectRounded', rotation: 0 })
  }, extra.callbacks || {});
  return Object.assign({
    enabled: true, backgroundColor: C.surface, titleColor: C.text, bodyColor: C.text, footerColor: C.muted,
    borderColor: C.border, borderWidth: 1, padding: 12, cornerRadius: 10, boxPadding: 6, boxWidth: 12, boxHeight: 12,
    usePointStyle: true, titleFont: { size: 13, weight: '700' }, bodyFont: { size: 13 }, footerFont: { size: 12, weight: '500' },
    titleMarginBottom: 6, footerMarginTop: 6, caretSize: 6
  }, extra, { callbacks });
}

function axis(extra = {}) {
  return Object.assign({ grid: { color: C.hairline, drawTicks: false }, border: { display: false }, ticks: { color: C.muted, padding: 6 } }, extra);
}

const LINE_W = 2;
const PAD_TOP = 22;

function haloLabel(ctx, text, x, y, color, weight = 600) {
  ctx.font = `${weight} 12px ${C.font}`;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 4;
  ctx.strokeStyle = C.plot;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

/** Telje ühik plot-ala kohal vasakul (options.plugins.unitLabel.text); vajab layout.padding.top. */
const UNIT_PLUGIN = {
  id: 'unitLabel',
  afterDraw(chart, args, opts) {
    if (!opts || !opts.text) return;
    const { ctx, chartArea: a } = chart;
    const y = chart.scales.y;
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    haloLabel(ctx, opts.text, y && y.left != null ? y.left : a.left, a.top - 8, C.muted);
    const y2 = chart.scales.y2;
    if (opts.right && y2) {   // parempoolse telje ühik (Kärneri stiilis detsiiligraafikute hind)
      ctx.textAlign = 'right';
      haloLabel(ctx, opts.right, y2.right, a.top - 8, C.muted);
    }
    ctx.restore();
  }
};

/** Kärneri stiilis alade sildid (options.plugins.areaNotes.items: [{ from, to, dataset: [a, b], lines: [paks, väike] }]): ala keskel
 *  (detsiilid from…to) alumise joone all, kui seal on ruumi; muidu joonte vahel või ülemise kohal. Kitsal graafikul ainult esimene rida. */
const AREA_NOTES = {
  id: 'areaNotes',
  afterDatasetsDraw(chart, args, opts) {
    if (!opts || !Array.isArray(opts.items)) return;
    const { ctx, chartArea: area, scales: { x, y } } = chart;
    const narrow = area.right - area.left < 520;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const item of opts.items) {
      const lines = narrow ? item.lines.slice(0, 1) : item.lines;
      const mid = (item.from + item.to) / 2;
      const px = x.getPixelForValue(mid);
      const at = ds => {   // joone väärtus murdosalisel indeksil (lineaarne vahepealne)
        const data = chart.data.datasets[ds].data;
        const i0 = Math.floor(mid);
        const i1 = Math.min(data.length - 1, i0 + 1);
        return y.getPixelForValue(data[i0] + (data[i1] - data[i0]) * (mid - i0));
      };
      const ya = at(item.dataset[0]);
      const yb = at(item.dataset[1]);
      const h = lines.length * 15;
      const lower = Math.max(ya, yb);
      const upper = Math.min(ya, yb);
      let py;
      if (lower + 12 + h <= area.bottom - 4) py = lower + 12 + h / 2;
      else if (lower - upper >= h + 12) py = (ya + yb) / 2;
      else py = upper - h / 2 - 10;
      py = Math.max(area.top + h / 2, Math.min(area.bottom - h / 2, py));
      ctx.font = `700 13px ${C.font}`;
      const w = Math.max(...lines.map((l, i) => { ctx.font = i ? `500 11px ${C.font}` : `700 13px ${C.font}`; return ctx.measureText(l).width; }));
      const cx = Math.max(area.left + w / 2 + 2, Math.min(area.right - w / 2 - 2, px));
      lines.forEach((line, i) => {
        const yy = py - (h / 2) + 7.5 + i * 15;
        ctx.font = i ? `500 11px ${C.font}` : `700 13px ${C.font}`;
        ctx.lineJoin = 'round';
        ctx.lineWidth = 4;
        ctx.strokeStyle = C.plot;
        ctx.strokeText(line, cx, yy);
        ctx.fillStyle = i ? C.muted : C.text;
        ctx.fillText(line, cx, yy);
      });
    }
    ctx.restore();
  }
};

/** x-telje otste märkused Kärneri moodi: „← odavaim 10 %“ vasakul ja „kalleim 10 % →“ paremal (vajab layout.padding.bottom). */
const AXIS_ENDS = {
  id: 'axisEnds',
  afterDraw(chart, args, opts) {
    if (!opts || !opts.left) return;
    const { ctx, scales: { x } } = chart;
    ctx.save();
    ctx.font = `500 11px ${C.font}`;
    ctx.fillStyle = C.muted;
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'left';
    ctx.fillText(opts.left, x.getPixelForValue(0) - 10, chart.height - 2);
    ctx.textAlign = 'right';
    ctx.fillText(opts.right, x.getPixelForValue(x.ticks.length - 1) + 10, chart.height - 2);
    ctx.restore();
  }
};

/** Tekstisildid elementide juures (options.plugins.pointLabels.items: [{ dataset, index, text, pos: 'top'|'bottom'|'right'|'end' }]);
 *  kattuv silt jääb ära (väärtus on tooltipis). */
const POINT_LABELS = {
  id: 'pointLabels',
  afterDatasetsDraw(chart, args, opts) {
    if (!opts || !Array.isArray(opts.items)) return;
    const { ctx, chartArea: a } = chart;
    const boxes = [];
    ctx.save();
    ctx.font = `600 12px ${C.font}`;
    for (const item of opts.items) {
      const meta = chart.getDatasetMeta(item.dataset);
      const node = meta && !meta.hidden ? meta.data[item.index] : null;
      if (!node) continue;
      const p = node.getProps(['x', 'y', 'base'], true);
      const w = ctx.measureText(item.text).width;
      let x;
      let y;
      if (item.pos === 'end') { x = Math.max(p.x, p.base) + 6; y = p.y + 4; }
      else if (item.pos === 'right') { x = p.x + 9; y = p.y + 4; }
      else { x = p.x - w / 2; y = item.pos === 'bottom' ? p.y + 16 : p.y - 8; }
      x = Math.min(Math.max(x, a.left), chart.width - w - 2);
      y = Math.max(y, a.top + 10);
      const box = { x0: x, x1: x + w, y0: y - 12, y1: y + 2 };
      if (boxes.some(b => box.x0 < b.x1 + 4 && box.x1 + 4 > b.x0 && box.y0 < b.y1 + 1 && box.y1 + 1 > b.y0)) continue;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      haloLabel(ctx, item.text, x, y, item.muted ? C.muted : C.text, item.muted ? 600 : 700);
      boxes.push(box);
    }
    ctx.restore();
  }
};

/** Aku graafiku suunasildid plot-ala sees: „laeti ↑“ üleval ja „tühjenes ↓“ all. */
const BAT_LABELS = {
  id: 'batLabels',
  afterDraw(chart) {
    const { ctx, chartArea: a, scales: { y } } = chart;
    ctx.save();
    ctx.textAlign = 'right';
    if (y.max > 0) { ctx.textAlign = 'right'; ctx.textBaseline = 'top'; haloLabel(ctx, 'laeti ↑', a.right - 4, a.top + 4, C.muted); }
    if (y.min < 0) { ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; haloLabel(ctx, 'tühjenes ↓', a.left + 4, a.bottom - 4, C.muted); }
    ctx.restore();
  }
};

/** Viirutus (vähem ostetud = aku kattis): lõuendimuster aku värviga, teema vahetusel uus. */
function hatch(color) {
  const size = 8;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d');
  g.strokeStyle = color;
  g.lineWidth = 1.6;
  for (let o = -size; o <= size * 2; o += 5) { g.beginPath(); g.moveTo(o, 0); g.lineTo(o + size, size); g.stroke(); }
  return g.createPattern(canvas, 'repeat');
}

let measureCtx = null;
function textWidth(text, font) {
  measureCtx = measureCtx || document.createElement('canvas').getContext('2d');
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

/** Loob graafiku või uuendab olemasolevat (sama tüüp). */
function upsert(id, config, recreate = false) {
  const canvas = byId(id);
  const existing = state.charts.get(id);
  if (existing && !recreate && existing.config.type === config.type) {
    existing.data.labels = config.data.labels;
    existing.data.datasets.forEach((ds, i) => Object.assign(ds, config.data.datasets[i]));
    if (existing.data.datasets.length !== config.data.datasets.length) existing.data.datasets = config.data.datasets;
    existing.options = config.options;
    existing.update();
    return existing;
  }
  if (existing) existing.destroy();
  const chart = new Chart(canvas, config);
  state.charts.set(id, chart);
  return chart;
}

/** Kaardi teade (andmed puuduvad või laadimine ebaõnnestus); null eemaldab selle. Peidab kaardi märgitud osad. */
function cardNotice(sectionId, text, selector = ':scope > .chart-box, :scope > .legend, :scope > .stats, :scope > .table-view, :scope > .dets-ann, :scope > .dets-sub, :scope > .card__charts') {
  const section = byId(sectionId);
  for (const node of section.querySelectorAll(selector)) node.hidden = Boolean(text);
  let notice = section.querySelector(':scope > .notice');
  if (!text) { if (notice) notice.remove(); return; }
  if (!notice) {
    notice = el('p', { class: 'notice' });
    section.querySelector(':scope > .card__head').after(notice);
  }
  notice.textContent = text;
}

/** Plaadi number loendab nullist (~0,9 s): „<väärtus> <small>ühik</small>“. */
function countUp(node, value, format, unit = '') {
  const token = (node.$count = (node.$count || 0) + 1);
  const paint = v => node.replaceChildren(format(v), ...(unit ? [el('small', { text: ` ${unit}` })] : []));
  if (value == null || !Number.isFinite(value)) { delete node.dataset.count; node.textContent = '—'; return; }
  if (!motion()) { delete node.dataset.count; paint(value); return; }
  node.dataset.count = '1';
  const t0 = performance.now();
  const step = now => {
    if (node.$count !== token) return;
    const p = Math.min(1, (now - t0) / 900);
    paint(value * (1 - Math.pow(1 - p, 3)));
    if (p < 1) requestAnimationFrame(step);
    else delete node.dataset.count;
  };
  requestAnimationFrame(step);
}

function setText(id, text) { byId(id).textContent = text; }

/** Tabeli rida: esimene lahter <th scope="row">, ülejäänud <td>. */
function tableRow(cells, cls) {
  return el('tr', cls ? { class: cls } : {}, cells.map((c, i) => el(i === 0 ? 'th' : 'td', i === 0 ? { scope: 'row', text: c } : { text: c })));
}

/* ==========================================================================
   7. Graafikud
   ========================================================================== */
function drawKasu() {
  const recs = periodDays(state.kasuRange);
  const t = totals(recs);
  if (!t.days) { cardNotice('section-kasu', state.errors.days || 'Päevakokkuvõtteid pole veel.', ':scope > .chart-box, :scope > .stats'); return; }
  cardNotice('section-kasu', null, ':scope > .chart-box, :scope > .stats');
  const from = recs.find(hasEuros).paev;
  const to = [...recs].reverse().find(hasEuros).paev;
  setText('kasu-note', `${dateShort.format(keyDate(from))} – ${dateShort.format(keyDate(to))}, ${t.days} päeva` + (t.skipped ? ` (${t.skipped} päeva eurodeta jäi välja)` : ''));
  const gain = t.solar + t.battery;
  countUp(byId('kpi-value'), t.value, v => NF.d0.format(v), '€');
  setText('kpi-value-sub', `${fmtKwh(t.load)} · ${fmtCents(100 * t.value / t.load)}`);
  countUp(byId('kpi-paid'), t.paid, v => NF.d0.format(v), '€');
  setText('kpi-paid-sub', `tarbitud kWh kohta ${fmtCents(100 * t.paid / t.load)}`);
  countUp(byId('kpi-solar'), t.solar, v => NF.d0.format(v), '€');
  setText('kpi-solar-sub', `${pct(t.solar, gain)} % kasust · toodang ${fmtKwh(t.pv)}`);
  countUp(byId('kpi-battery'), t.battery, v => NF.d0.format(v), '€');
  setText('kpi-battery-sub', `${pct(t.battery, gain)} % kasust · ${NF.d0.format(t.discharge / state.batteryKwh)} täistsüklit`);
  if (!chartsOk()) return;

  const V = t.value;
  const rows = [
    { label: 'Tarbimise väärtus', a: 0, b: V, color: C.home, text: fmtEur(V) },
    { label: 'Päikese kasu', a: V - t.solar, b: V, color: C.solar, text: signed(-t.solar, fmtEur) },
    { label: 'Aku kasu', a: V - t.solar - t.battery, b: V - t.solar, color: C.battery, text: signed(-t.battery, fmtEur) },
    { label: 'Inverteri kaod', a: V - t.solar - t.battery, b: V - t.solar - t.battery - t.loss, color: C.mix(C.text, 0.35), text: signed(-t.loss, fmtEur) },
    { label: 'Makstud võrgule', a: 0, b: t.paid, color: C.grid, text: fmtEur(t.paid) }
  ];
  const endPad = Math.max(...rows.map(r => textWidth(r.text, `600 12px ${C.font}`))) + 12;
  byId('c-kosk').setAttribute('aria-label', `Tarbimise väärtus ${fmtEur(V)}, päikese kasu ${fmtEur(t.solar)}, aku kasu ${fmtEur(t.battery)}, inverteri kaod ${fmtEur(-t.loss)}, makstud võrgule ${fmtEur(t.paid)}.`);
  upsert('c-kosk', {
    type: 'bar',
    plugins: [POINT_LABELS],
    data: {
      labels: rows.map(r => r.label),
      datasets: [{ data: rows.map(r => [Math.min(r.a, r.b), Math.max(r.a, r.b)]), backgroundColor: rows.map(r => r.color),
        borderRadius: 3, borderSkipped: false, barPercentage: 0.7, categoryPercentage: 0.9 }]
    },
    options: {
      indexAxis: 'y', responsive: true, maintainAspectRatio: false, animation: barAnimation(60),
      layout: { padding: { right: endPad } },
      plugins: {
        legend: { display: false },
        pointLabels: { items: rows.map((r, i) => ({ dataset: 0, index: i, text: r.text, pos: 'end' })) },
        tooltip: tooltip({ callbacks: {
          label: item => ` ${rows[item.dataIndex].text}`,
          footer: items => {
            const r = rows[items[0].dataIndex];
            if (r.label === 'Inverteri kaod') return 'ostetud või toodetud, aga ei jõudnud tarbimisse ega akusse';
            if (r.label === 'Tarbimise väärtus') return 'kogu tarbimine tarbimise hetke lõpphinnaga';
            return `${pct(Math.abs(r.b - r.a), V)} % tarbimise väärtusest`;
          }
        } })
      },
      scales: {
        x: axis({ beginAtZero: true, max: V, ticks: { color: C.muted, padding: 6, maxTicksLimit: 6, callback: v => NF.d0.format(v) } }),
        y: axis({ grid: { display: false }, ticks: { color: C.text, padding: 8, font: { weight: '600' } } })
      }
    }
  });
}

function drawKuud() {
  const months = monthRows();
  if (!months.length) { cardNotice('section-kuud', state.errors.days || 'Päevakokkuvõtteid pole veel.'); return; }
  cardNotice('section-kuud', null);
  const partial = months.filter(m => m.partial);
  setText('kuud-note', partial.length ? `Heledam tulp: poolik kuu (${partial.map(m => `${monthShort.format(monthDate(m.kuu))} ${m.days} p`).join(', ')})` : '');
  const labels = months.map(m => monthShort.format(monthDate(m.kuu)));
  const fill = (color, list) => list.map(m => (m.partial ? C.partial(color) : color));
  byId('c-kuud').setAttribute('aria-label', 'Kuude rahavoog: ' + months.map(m => `${labels[months.indexOf(m)]} makstud ${fmtEur(m.paid)}, päike ${fmtEur(m.solar)}, aku ${fmtEur(m.battery)}`).join('; ') + '.');
  if (chartsOk()) {
    const ds = (label, key, color) => ({ label, data: months.map(m => Math.max(0, m[key])), backgroundColor: fill(color, months), stack: 'k',
      borderColor: C.plot, borderWidth: { top: 2, left: 0, right: 0, bottom: 0 }, borderSkipped: false, maxBarThickness: 56 });
    upsert('c-kuud', {
      type: 'bar',
      plugins: [UNIT_PLUGIN, POINT_LABELS],
      data: { labels, datasets: [ds('Makstud võrgule', 'paid', C.grid), ds('Päikese kasu', 'solar', C.solar), ds('Aku kasu', 'battery', C.battery)] },
      options: {
        responsive: true, maintainAspectRatio: false, animation: barAnimation(40),
        layout: { padding: { top: PAD_TOP } },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          unitLabel: { text: '€' },
          pointLabels: { items: months.map((m, i) => ({ dataset: 2, index: i, text: NF.d0.format(m.value), pos: 'top' })) },
          tooltip: tooltip({ callbacks: {
            title: items => { const m = months[items[0].dataIndex]; return capitalize(monthLong.format(monthDate(m.kuu))) + (m.partial ? ` (${m.days} päeva)` : ''); },
            label: item => ` ${item.dataset.label}: ${fmtEur(item.parsed.y)}`,
            footer: items => {
              const m = months[items[0].dataIndex];
              return [`Tarbimise väärtus ${fmtEur(m.value)}`, `Inverteri kaod ${fmtEur(-m.loss)}`, `Maja maksis ${fmtCents(100 * m.paid / m.load)}`];
            }
          } })
        },
        scales: {
          x: axis({ stacked: true, grid: { display: false }, ticks: { color: C.muted, maxRotation: 0, autoSkip: true } }),
          y: axis({ stacked: true, beginAtZero: true, ticks: { color: C.muted, padding: 6, maxTicksLimit: 6, callback: v => NF.d0.format(v) } })
        }
      }
    });
  }
  const tot = totals(state.days);
  byId('kuud-tbody').replaceChildren(...months.map(m => tableRow([
    capitalize(monthLong.format(monthDate(m.kuu))) + (m.partial ? ` (${m.days} p)` : ''), NF.d0.format(m.load), NF.d0.format(m.pv), NF.d0.format(m.imp),
    NF.d0.format(m.value), NF.d0.format(m.paid), NF.d0.format(m.solar), NF.d0.format(m.battery), signed(m.loss, NF.d0.format), NF.d1.format(100 * m.paid / m.load)
  ])));
  byId('kuud-tfoot').replaceChildren(tableRow(['Kokku', NF.d0.format(tot.load), NF.d0.format(tot.pv), NF.d0.format(tot.imp), NF.d0.format(tot.value),
    NF.d0.format(tot.paid), NF.d0.format(tot.solar), NF.d0.format(tot.battery), signed(tot.loss, NF.d0.format), NF.d1.format(100 * tot.paid / tot.load)]));
}

/** Perioodi lüliti olemasolevate kuude järgi (Kõik kuud + iga 15-min ajalooga kuu); kehtib mõlemale detsiilikaardile. */
function buildPeriodControl() {
  const box = byId('dets-period');
  const months = state.months.filter(m => m.days.length);
  const values = ['all', ...months.map(m => m.kuu)];
  if (!values.includes(state.detsPeriod)) state.detsPeriod = 'all';
  const nodes = [el('legend', { class: 'visually-hidden', text: 'Periood' })];
  for (const v of values) {
    const id = `dets-${v}`;
    const input = el('input', { type: 'radio', name: 'dets-period', id, value: v, checked: v === state.detsPeriod });
    input.addEventListener('change', () => {
      if (!input.checked) return;
      state.detsPeriod = v;
      for (const s2 of ['dets', 'ost', 'myyk']) if (state.drawn.has(s2)) drawSection(s2);
    });
    nodes.push(input, el('label', { for: id, text: v === 'all' ? 'Kõik kuud' : monthShort.format(monthDate(v)) }));
  }
  box.replaceChildren(...nodes);
  box.hidden = months.length < 1;
}

/** Valitud perioodi nimi Kärneri pealkirja moodi: „oktoober 2026 – detsember 2026“ või üks kuu. */
function periodLabel(d) {
  const a = monthLong.format(monthDate(d.from.slice(0, 7)));
  const b = monthLong.format(monthDate(d.to.slice(0, 7)));
  return a === b ? a : `${a} – ${b}`;
}

function historyNotice() {
  const missing = missingHistoryDays();
  return state.errors.history || (missing ? `15-min ajalugu alles kogutakse (${missing} päeva ootel); töövoog lisab seda iga käivitusega.` : '15-min ajalugu pole veel.');
}

function drawDets() {
  const d = deciles(state.detsPeriod, 'hind', ['ost', 'tarb']);
  const missing = missingHistoryDays();
  if (!d) { setText('dets-note', historyNotice()); return; }
  setText('dets-note', `${dateShort.format(keyDate(d.from))} – ${dateShort.format(keyDate(d.to))}` + (missing ? ` · ${missing} päeva ajalugu veel ootel` : ''));
}

/** Kärneri stiilis detsiiligraafik: kaks kWh joont (a = täidetud ala nullist, b = arvesti joon), nende vahe alana
 *  (rohkem = täide, vähem = viirutus) ja grupi keskmine hind katkendjoonena paremal teljel. */
function karnerChart(canvasId, d, cfg) {
  const g = d.groups;
  const parts = areaParts(g, cfg.b.key, cfg.a.key);
  const notes = [];
  const note = (p, sign, verb) => {
    if (!p.peak || p.kwh < 0.5) return;
    notes.push({ from: p.first - 1, to: p.last - 1, dataset: [0, 1],
      lines: [`${sign}${fmtKwh(p.kwh)}`, `${verb} ${cfg.money(p)} (${fmtCents(p.price)})`] });
  };
  note(parts.more, '+', cfg.moreText);
  note(parts.less, '−', cfg.lessText);
  const prices = g.map(x => x.price);
  const wide = byId(canvasId).parentElement.clientWidth >= 520;
  byId(canvasId).setAttribute('aria-label', `${cfg.title}: ` + g.map(x => `D${x.nr} ${cfg.a.label.toLowerCase()} ${fmtKwh(x[cfg.a.key])}, ${cfg.b.label.toLowerCase()} ${fmtKwh(x[cfg.b.key])}, ${cfg.priceLabel.toLowerCase()} ${fmtCents(x.price)}`).join('; ') + '.');
  upsert(canvasId, {
    type: 'line',
    plugins: [UNIT_PLUGIN, POINT_LABELS, AREA_NOTES, AXIS_ENDS],
    data: {
      labels: g.map(x => `D${x.nr}`),
      datasets: [
        { label: cfg.a.label, data: g.map(x => x[cfg.a.key]), yAxisID: 'y', borderColor: cfg.a.color, backgroundColor: C.alpha(cfg.a.color, 0.16),
          fill: 'origin', borderWidth: LINE_W, pointRadius: 3, pointHoverRadius: 5, pointBackgroundColor: cfg.a.color, tension: 0, order: 3 },
        { label: cfg.b.label, data: g.map(x => x[cfg.b.key]), yAxisID: 'y', borderColor: cfg.b.color, backgroundColor: cfg.b.color,
          fill: { target: 0, above: C.alpha(C.battery, 0.38), below: hatch(C.alpha(cfg.lessColor, 0.7)) }, borderWidth: LINE_W + 0.5, pointRadius: 3.5,
          pointHoverRadius: 5, pointBackgroundColor: cfg.b.color, tension: 0, order: 2 },
        { label: cfg.priceLabel, data: prices, yAxisID: 'y2', borderColor: C.text, backgroundColor: C.text, borderDash: [5, 4], borderWidth: 1.5,
          pointRadius: 3, pointHoverRadius: 5, pointBackgroundColor: C.text, fill: false, tension: 0, order: 1 }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false, animation: motion() ? { duration: 700 } : false,
      layout: { padding: { top: PAD_TOP, bottom: 16 } },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        unitLabel: { text: 'kWh', right: 's/kWh' },
        axisEnds: { left: wide ? '← odavaim 10 %' : '← odavaim', right: wide ? 'kalleim 10 % →' : 'kalleim →' },
        areaNotes: { items: notes },
        pointLabels: { items: g.map((x, i) => (x.price != null ? { dataset: 2, index: i, text: NF.d1.format(x.price), pos: 'top' } : null)).filter(Boolean) },
        tooltip: tooltip({ callbacks: {
          title: items => `D${g[items[0].dataIndex].nr} · ${cfg.priceLabel.toLowerCase()} ${fmtCents(g[items[0].dataIndex].price)}`,
          label: item => (item.datasetIndex === 2 ? null : ` ${item.dataset.label}: ${fmtKwh(item.parsed.y)}`),
          footer: items => cfg.footer(g[items[0].dataIndex])
        } })
      },
      scales: {
        x: axis({ grid: { display: false }, ticks: { color: C.text, maxRotation: 0, autoSkip: false, font: { weight: '600' } } }),
        y: axis({ beginAtZero: true, grace: '8%', ticks: { color: C.muted, padding: 6, maxTicksLimit: 6, callback: v => NF.d0.format(v) } }),
        y2: axis({ position: 'right', beginAtZero: Math.min(...prices.filter(v => v != null)) >= 0, grace: '12%', grid: { drawOnChartArea: false, drawTicks: false },
          ticks: { color: C.muted, padding: 6, maxTicksLimit: 6, callback: v => NF.d0.format(v) } })
      }
    }
  });
  return parts;
}

function stat(id, value, unit, sub, digits = 0) {
  countUp(byId(id), value, v => (digits ? NF.d1 : NF.d0).format(v), unit);
  setText(`${id}-sub`, sub);
}

function drawOst() {
  const d = deciles(state.detsPeriod, 'hind', ['ost', 'tarb']);
  if (!d) { cardNotice('section-ost', historyNotice()); return; }
  cardNotice('section-ost', null);
  const S = d.S;
  setText('ost-period', periodLabel(d));
  stat('ost-cheap', 100 * S('ost', d.cheap) / S('ost'), '%', `ostudest langes kõige odavamasse 30 % aega, tarbimisest ${NF.d0.format(100 * S('tarb', d.cheap) / S('tarb'))} %`);
  stat('ost-dear', 100 * S('ost', d.dear) / S('ost'), '%', `ostudest langes kõige kallimasse 30 % aega, tarbimisest ${NF.d0.format(100 * S('tarb', d.dear) / S('tarb'))} %`);
  stat('ost-price', 100 * S('ostEur') / S('ost'), 's/kWh', `keskmine ostuhind arvesti järgi, tarbimise hetkel ostes ${fmtCents(100 * S('tarbEur') / S('tarb'))}`, 1);
  stat('ost-gain', S('tarbEur') - S('ostEur'), '€', `väiksem kulu: ostud arvesti järgi ${fmtEur(S('ostEur'))}, tarbimise hetkel ostes oleks maksnud ${fmtEur(S('tarbEur'))}`);
  setText('ost-foot', `Tarbitud ${fmtKwh(S('tarb'))}, ostetud ${fmtKwh(S('ost'))}. Arvesti järgi ostetud energia sisaldab ka akusse laetud energiat; tarbimine inverteri järgi.`);
  const laad = S('laad');
  const tyhj = S('tyhj');
  setText('akudets-note', laad > 0 && tyhj > 0
    ? `${NF.d0.format(100 * S('laad', d.cheap) / laad)} % laadimisest odavaimas 30 % ajas, ${NF.d0.format(100 * S('tyhj', d.dear) / tyhj)} % tühjendamisest kalleimas 30 % ajas` : '');
  if (!chartsOk()) return;
  karnerChart('c-ost', d, {
    title: 'Tarbitud ja ostetud kWh ning ostuhind hinnadetsiilides',
    a: { key: 'tarb', label: 'Tarbitud', color: C.home },
    b: { key: 'ost', label: 'Ostetud', color: C.grid },
    lessColor: C.battery, priceLabel: 'Ostuhind',
    moreText: 'lisaks ostetud, maksis', lessText: 'ostmata, väärtus',
    money: p => fmtEur(p.eur),
    footer: x => [`Vahe ${signed(x.ost - x.tarb, fmtKwh)} (${signed(x.ostEur - x.tarbEur, fmtEur)})`, `Aku laeti ${fmtKwh(x.laad)}, tühjenes ${fmtKwh(x.tyhj)}`]
  });
  // Aku samades gruppides: laetud (ala) ja tühjendatud (joon), ostuhind katkendjoonena
  const g = d.groups;
  byId('c-akudets').setAttribute('aria-label', 'Aku laadimine ja tühjendamine hinnadetsiilides: ' + g.map(x => `D${x.nr} laeti ${fmtKwh(x.laad)}, tühjenes ${fmtKwh(x.tyhj)}`).join('; ') + '.');
  const wide = byId('c-akudets').parentElement.clientWidth >= 520;
  upsert('c-akudets', {
    type: 'line',
    plugins: [UNIT_PLUGIN, POINT_LABELS, AXIS_ENDS],
    data: {
      labels: g.map(x => `D${x.nr}`),
      datasets: [
        { label: 'Laetud', data: g.map(x => x.laad), yAxisID: 'y', borderColor: C.battery, backgroundColor: C.alpha(C.battery, 0.22), fill: 'origin',
          borderWidth: LINE_W, pointRadius: 3, pointHoverRadius: 5, pointBackgroundColor: C.battery, tension: 0 },
        { label: 'Tühjendatud', data: g.map(x => x.tyhj), yAxisID: 'y', borderColor: C.past(C.battery), backgroundColor: hatch(C.past(C.battery)), fill: 'origin',
          borderWidth: LINE_W, pointRadius: 3, pointHoverRadius: 5, pointBackgroundColor: C.past(C.battery), tension: 0 },
        { label: 'Ostuhind', data: g.map(x => x.price), yAxisID: 'y2', borderColor: C.text, backgroundColor: C.text, borderDash: [5, 4], borderWidth: 1.5,
          pointRadius: 3, pointHoverRadius: 5, pointBackgroundColor: C.text, fill: false, tension: 0 }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false, animation: motion() ? { duration: 700 } : false,
      layout: { padding: { top: PAD_TOP, bottom: 16 } },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        unitLabel: { text: 'kWh', right: 's/kWh' },
        axisEnds: { left: wide ? '← odavaim 10 %' : '← odavaim', right: wide ? 'kalleim 10 % →' : 'kalleim →' },
        pointLabels: { items: wide ? g.flatMap((x, i) => [
          x.laad >= 1 ? { dataset: 0, index: i, text: NF.d0.format(x.laad), pos: 'top', muted: true } : null,
          x.tyhj >= 1 ? { dataset: 1, index: i, text: NF.d0.format(x.tyhj), pos: 'top', muted: true } : null
        ]).filter(Boolean) : [] },
        tooltip: tooltip({ callbacks: {
          title: items => `D${g[items[0].dataIndex].nr} · ostuhind ${fmtCents(g[items[0].dataIndex].price)}`,
          label: item => (item.datasetIndex === 2 ? null : ` ${item.dataset.label}: ${fmtKwh(item.parsed.y)}`)
        } })
      },
      scales: {
        x: axis({ grid: { display: false }, ticks: { color: C.text, maxRotation: 0, autoSkip: false, font: { weight: '600' } } }),
        y: axis({ beginAtZero: true, grace: '10%', ticks: { color: C.muted, padding: 6, maxTicksLimit: 6, callback: v => NF.d0.format(v) } }),
        y2: axis({ position: 'right', beginAtZero: true, grace: '12%', grid: { drawOnChartArea: false, drawTicks: false },
          ticks: { color: C.muted, padding: 6, maxTicksLimit: 6, callback: v => NF.d0.format(v) } })
      }
    }
  });
}

function drawMyyk() {
  const d = deciles(state.detsPeriod, 'mhind', ['pv']);
  if (!d) {
    cardNotice('section-myyk', state.months.some(m => m.days.length) && !state.months.some(m => m.days.some(r => Array.isArray(r.mhind)))
      ? 'Müügihinna ajalugu pole veel (töövoog lisab selle).' : historyNotice());
    return;
  }
  cardNotice('section-myyk', null);
  const S = d.S;
  const pv = S('pv');
  const sold = S('myyk');
  const hasSales = sold >= Math.max(1, 0.01 * pv);
  setText('myyk-period', periodLabel(d));
  const prodDear = `${NF.d0.format(pv > 0 ? 100 * S('pv', d.dear) / pv : 0)} %`;
  const prodCheap = `${NF.d0.format(pv > 0 ? 100 * S('pv', d.cheap) / pv : 0)} %`;
  const atProd = pv > 0 ? 100 * S('pvEur') / pv : null;
  if (hasSales) {
    stat('myyk-dear', 100 * S('myyk', d.dear) / sold, '%', `müügist langes kõige kõrgema hinnaga 30 % aega, tootmisest ${prodDear}`);
    stat('myyk-cheap', 100 * S('myyk', d.cheap) / sold, '%', `müügist langes kõige odavamasse 30 % aega, tootmisest ${prodCheap}`);
    stat('myyk-price', 100 * S('myykEur') / sold, 's/kWh', `keskmine müügihind (inverter), tootmise hetkel müües ${fmtCents(atProd)}`, 1);
    stat('myyk-gain', S('myykEur') - S('pvEur'), '€', `rohkem teenitud: müük ${fmtEur(S('myykEur'))}, tootmise hetkel müües oleks teeninud ${fmtEur(S('pvEur'))}`);
  } else {   // maja kasutab päikese ise ära: Kärneri müügiplaatide asemel tootmise ajastus
    stat('myyk-dear', pv > 0 ? 100 * S('pv', d.dear) / pv : null, '%', `tootmisest langes kõige kõrgema hinnaga 30 % aega (võrku müüki praktiliselt pole: ${fmtKwh(sold)})`);
    stat('myyk-cheap', pv > 0 ? 100 * S('pv', d.cheap) / pv : null, '%', 'tootmisest langes kõige odavamasse 30 % aega');
    stat('myyk-price', atProd, 's/kWh', 'keskmine müügihind tootmise hetkel – nii palju oleks päikeseenergia võrku müües toonud', 1);
    stat('myyk-gain', S('pvEur'), '€', 'toodang tootmise hetke müügihinnaga; maja kasutas selle ise ära (päikese kasu: vt kasu jaotus)');
  }
  setText('myyk-foot', `Toodetud ${fmtKwh(pv)}, müüdud ${fmtKwh(sold)} (inverteri järgi). Siin on grupid järjestatud müügihinna järgi (börsihind ilma KM-ta − müügitasu); ` +
    'müüdud energia sisaldaks ka akust müüdud energiat.');
  if (!chartsOk()) return;
  karnerChart('c-myyk', d, {
    title: 'Toodetud ja müüdud kWh ning müügihind hinnadetsiilides',
    a: { key: 'pv', label: 'Toodetud', color: C.solar },
    b: { key: 'myyk', label: 'Müüdud', color: C.grid },
    lessColor: C.solar, priceLabel: 'Müügihind',
    moreText: 'lisaks müüdud, teenis', lessText: 'müümata, väärtus',
    money: p => fmtEur(p.eur),
    footer: x => [`Vahe ${signed(x.myyk - x.pv, fmtKwh)} (${signed(x.myykEur - x.pvEur, fmtEur)})`]
  });
}

function drawAku() {
  const months = monthRows().filter(m => m.charge > 1 && m.discharge > 1);
  if (!months.length) { cardNotice('section-aku', state.errors.days || 'Aku andmeid pole veel.'); return; }
  cardNotice('section-aku', null);
  const t = totals(state.days);
  const chPrice = 100 * t.chargeEur / t.charge;
  const disPrice = 100 * t.dischargeEur / t.discharge;
  countUp(byId('aku-flow'), t.charge, v => `${NF.d0.format(v)} / ${NF.d0.format(t.discharge * v / t.charge)}`, 'kWh');
  setText('aku-flow-sub', `${NF.d0.format(t.discharge / state.batteryKwh)} täistsüklit, laetuse muutus ${signed(t.socKwh, fmtKwh)}`);
  countUp(byId('aku-loss'), t.batLoss, v => NF.d0.format(v), 'kWh');
  setText('aku-loss-sub', `${NF.d1.format(100 * t.batLoss / t.charge)} % laetud energiast, laadimishinnaga ≈ ${fmtEur(t.batLoss * t.chargeEur / t.charge)}`);
  countUp(byId('aku-spread'), disPrice - chPrice, v => NF.d1.format(v), 's/kWh');
  setText('aku-spread-sub', `laadimine ${fmtCents(chPrice)} → tühjendamine ${fmtCents(disPrice)}`);
  countUp(byId('aku-gain'), t.battery, v => NF.d0.format(v), '€');
  setText('aku-gain-sub', 'kaod juba maha arvatud');

  const labels = months.map(m => monthShort.format(monthDate(m.kuu)));
  const lo = months.map(m => 100 * m.chargeEur / m.charge);
  const hi = months.map(m => 100 * m.dischargeEur / m.discharge);
  byId('c-aku').setAttribute('aria-label', 'Aku laadimise keskmine hind ja tühjendatud kWh väärtus: ' + months.map((m, i) => `${labels[i]} ${fmtCents(lo[i])} → ${fmtCents(hi[i])}`).join('; ') + '.');
  if (chartsOk()) {
    const items = [];
    months.forEach((m, i) => {
      items.push({ dataset: 2, index: i, text: NF.d1.format(hi[i]), pos: 'top' });
      items.push({ dataset: 1, index: i, text: NF.d1.format(lo[i]), pos: 'right', muted: true });
    });
    upsert('c-aku', {
      type: 'bar',
      plugins: [UNIT_PLUGIN, POINT_LABELS],
      data: {
        labels,
        datasets: [
          { type: 'bar', label: 'Vahe', data: months.map((m, i) => [Math.min(lo[i], hi[i]), Math.max(lo[i], hi[i])]), backgroundColor: months.map(m => C.alpha(C.battery, m.partial ? 0.25 : 0.45)),
            barThickness: 4, borderRadius: 2, order: 3 },
          { type: 'line', label: 'Laadimine', data: lo, showLine: false, pointRadius: 6, pointHoverRadius: 7, pointBackgroundColor: C.plot, pointBorderColor: C.battery, pointBorderWidth: 2, order: 1 },
          { type: 'line', label: 'Tühjendamine', data: hi, showLine: false, pointRadius: 6, pointHoverRadius: 7, pointBackgroundColor: C.battery, pointBorderColor: C.battery, order: 1 }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: motion() ? { duration: 600 } : false,
        layout: { padding: { top: PAD_TOP, right: 28 } },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          unitLabel: { text: 's/kWh' },
          pointLabels: { items },
          tooltip: tooltip({
            filter: item => item.datasetIndex > 0,
            callbacks: {
              title: its => { const m = months[its[0].dataIndex]; return capitalize(monthLong.format(monthDate(m.kuu))) + (m.partial ? ` (${m.days} päeva)` : ''); },
              label: item => ` ${item.dataset.label}: ${fmtCents(item.parsed.y)}`,
              footer: its => {
                const m = months[its[0].dataIndex];
                return [`Laeti ${fmtKwh(m.charge)}, tühjenes ${fmtKwh(m.discharge)}`, `Kaod ${fmtKwh(m.batLoss)} (${NF.d1.format(100 * m.batLoss / m.charge)} %)`, `Aku kasu ${fmtEur(m.battery)}`];
              }
            }
          })
        },
        scales: {
          x: axis({ grid: { display: false }, ticks: { color: C.muted, maxRotation: 0 } }),
          y: axis({ beginAtZero: true, ticks: { color: C.muted, padding: 6, maxTicksLimit: 6, callback: v => NF.d0.format(v) } })
        }
      }
    });
  }
  byId('aku-tbody').replaceChildren(...months.map((m, i) => tableRow([
    capitalize(monthLong.format(monthDate(m.kuu))) + (m.partial ? ` (${m.days} p)` : ''), NF.d0.format(m.charge), NF.d0.format(m.discharge), signed(m.socKwh, NF.d0.format),
    NF.d0.format(m.batLoss), NF.d1.format(100 * m.batLoss / m.charge), NF.d1.format(m.discharge / state.batteryKwh), NF.d1.format(lo[i]), NF.d1.format(hi[i]), NF.d0.format(m.battery)
  ])));
  byId('aku-tfoot').replaceChildren(tableRow(['Kokku', NF.d0.format(t.charge), NF.d0.format(t.discharge), signed(t.socKwh, NF.d0.format), NF.d0.format(t.batLoss),
    NF.d1.format(100 * t.batLoss / t.charge), NF.d0.format(t.discharge / state.batteryKwh), NF.d1.format(chPrice), NF.d1.format(disPrice), NF.d0.format(t.battery)]));
}

/* ---------- Soojuskaart (lõuend; tooltip .tooltip kasti sees) ---------- */
function luminance(color) {
  const rgb = parseColor(color);
  if (!rgb) return 1;
  const lin = c => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}

/** rows: [{ label, cells: [24 × objekt] }]; value(cell) -> number|null; color(v) -> '#rrggbb'; tip(row, hour, cell) -> [pealkiri, …read]. */
function drawHeat(box, { rows, value, color, tip, cellH, legend, printFmt }) {
  box.replaceChildren();
  if (!rows.length) { box.append(el('p', { class: 'heat__empty', text: 'Andmeid pole veel.' })); return; }
  const font = `12px ${C.font}`;
  const W = Math.max(240, box.clientWidth);
  const left = Math.ceil(Math.max(...rows.map(r => textWidth(r.label, font)), 20)) + 8;
  const top = 18;
  const legendH = legend ? 34 : 0;
  const cw = (W - left) / 24;
  const H = top + rows.length * cellH + legendH + 4;
  const dpr = window.devicePixelRatio || 1;
  const canvas = el('canvas', { width: Math.round(W * dpr), height: Math.round(H * dpr) });
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.font = font;
  ctx.fillStyle = C.muted;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const every = cw >= 22 ? 2 : 3;
  for (let h = 0; h < 24; h += every) ctx.fillText(String(h), left + (h + 0.5) * cw, top / 2);
  ctx.textAlign = 'right';
  rows.forEach((r, i) => { if (r.label) ctx.fillText(r.label, left - 6, top + (i + 0.5) * cellH); });
  const gap = cellH >= 20 ? 2 : 1;
  const print = printFmt && cw >= 26 && cellH >= 20;
  ctx.textAlign = 'center';
  ctx.font = `600 10px ${C.font}`;
  rows.forEach((r, i) => r.cells.forEach((c, h) => {
    const v = value(c);
    if (v == null) return;
    const fill = color(v);
    ctx.fillStyle = fill;
    ctx.fillRect(left + h * cw + gap / 2, top + i * cellH + gap / 2, cw - gap, cellH - gap);
    if (print) {
      ctx.fillStyle = luminance(fill) < 0.32 ? '#ffffff' : C.text;
      ctx.fillText(printFmt(v), left + (h + 0.5) * cw, top + (i + 0.5) * cellH + 0.5);
    }
  }));
  if (legend) {
    const y0 = top + rows.length * cellH + 10;
    const lw = Math.min(260, W - left);
    const sw = lw / legend.stops.length;
    legend.stops.forEach((v, i) => { ctx.fillStyle = color(v); ctx.fillRect(left + i * sw, y0, sw - 1, 10); });
    ctx.font = font;
    ctx.fillStyle = C.muted;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillText(legend.left, left, y0 + 13);
    ctx.textAlign = 'right';
    ctx.fillText(legend.right, left + lw, y0 + 13);
    if (legend.mid) { ctx.textAlign = 'center'; ctx.fillText(legend.mid, left + lw / 2, y0 + 13); }
  }
  const tipEl = el('div', { class: 'tooltip', hidden: true });
  box.append(canvas, tipEl);
  const show = ev => {
    const rect = canvas.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;
    const h = Math.floor((x - left) / cw);
    const i = Math.floor((y - top) / cellH);
    const row = rows[i];
    const cell = row && h >= 0 && h < 24 ? row.cells[h] : null;
    if (!cell || value(cell) == null) { tipEl.hidden = true; return; }
    const [title, ...lines] = tip(row, h, cell);
    tipEl.replaceChildren(el('strong', { text: title }), ...lines.map(l => el('span', { text: l })));
    tipEl.hidden = false;
    const tw = tipEl.offsetWidth;
    const th = tipEl.offsetHeight;
    let tx = x + 14;
    if (tx + tw > box.clientWidth) tx = Math.max(0, x - 14 - tw);
    tipEl.style.left = `${tx}px`;
    tipEl.style.top = `${Math.max(0, Math.min(y - th / 2, H - th))}px`;
  };
  canvas.addEventListener('pointermove', show);
  canvas.addEventListener('pointerdown', show);
  canvas.addEventListener('pointerleave', () => { tipEl.hidden = true; });
  box.setAttribute('aria-label', legend && legend.aria ? legend.aria : box.getAttribute('aria-label'));
}

function quantile(values, q) {
  const s = values.filter(v => v != null).sort((a, b) => a - b);
  if (!s.length) return null;
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
}

function drawKaart() {
  const recs = state.months.flatMap(m => m.days);
  if (!recs.length) {
    const missing = missingHistoryDays();
    cardNotice('section-kaart', state.errors.history || (missing ? `15-min ajalugu alles kogutakse (${missing} päeva ootel).` : '15-min ajalugu pole veel.'));
    return;
  }
  cardNotice('section-kaart', null);
  // 1. Tarbimine kuu × kellatund
  const byMonth = hourGrid(recs, r => r.paev.slice(0, 7)).sort((a, b) => (a.key < b.key ? -1 : 1));
  const kws = byMonth.flatMap(r => r.cells.map(c => c.kw)).filter(v => v != null);
  const lo = Math.min(...kws);
  const hi = Math.max(...kws);
  const seq = (base, a0, a1) => v => mixColor(base, C.plot, 0.08 + 0.87 * Math.max(0, Math.min(1, (v - a0) / (a1 - a0 || 1))));
  drawHeat(byId('heat-tarb'), {
    rows: byMonth.map(r => ({ label: monthShort.format(monthDate(r.key)), key: r.key, cells: r.cells })),
    value: c => c.kw, color: seq(C.home, lo, hi), cellH: 26, printFmt: v => NF.d0.format(v),
    tip: (row, h, c) => [`${capitalize(monthLong.format(monthDate(row.key)))}, kell ${h}–${h + 1}`, `${NF.d1.format(c.kw)} kW keskmiselt`, `${NF.d0.format(c.days)} päeva`],
    legend: { stops: Array.from({ length: 7 }, (_, i) => lo + (hi - lo) * i / 6), left: `${NF.d0.format(lo)} kW`, right: `${NF.d0.format(hi)} kW`,
      aria: `Maja keskmine tarbimine kuu ja kellaaja järgi, ${NF.d1.format(lo)} kuni ${NF.d1.format(hi)} kW.` }
  });
  // 2. Ost − tarbimine või lõpphind: päev × kellatund, viimased CONFIG.kaardiPaevi päeva
  const lastRecs = [...recs].sort((a, b) => (a.paev < b.paev ? -1 : 1)).slice(-CONFIG.kaardiPaevi);
  const byDay = hourGrid(lastRecs, r => r.paev).sort((a, b) => (a.key < b.key ? -1 : 1));
  const weekday = key => keyDate(key).getUTCDay();
  const firstMon = byDay.findIndex(r => weekday(r.key) === 1);
  const dayLabel = (key, i) => (weekday(key) === 1 || (i === 0 && (firstMon < 0 || firstMon >= 3)) ? `${Number(key.slice(8, 10))}.${Number(key.slice(5, 7))}` : '');
  const rows = byDay.map((r, i) => ({ label: dayLabel(r.key, i), key: r.key, cells: r.cells }));
  setText('heat-shift-hint', byDay.length ? `kW, ${dateShort.format(keyDate(byDay[0].key))} – ${dateShort.format(keyDate(byDay[byDay.length - 1].key))}` : '');
  const tipDay = (row, h, c) => [`${dateShort.format(keyDate(row.key))}, kell ${h}–${h + 1}`,
    c.ostKw != null ? `Ost võrgust ${NF.d1.format(c.ostKw)} kW` : 'Ost võrgust —', c.tarbKw != null ? `Tarbimine ${NF.d1.format(c.tarbKw)} kW` : `Tarbimine ${NF.d1.format(c.kw)} kW`,
    c.nihe != null ? `Vahe ${signed(c.nihe, NF.d1.format)} kW` : '', c.hind != null ? `Lõpphind ${fmtCents(c.hind)}` : ''].filter(Boolean);
  const box = byId('heat-day');
  if (state.heatMetric === 'hind') {
    const vals = byDay.flatMap(r => r.cells.map(c => c.hind)).filter(v => v != null);
    const pLo = Math.min(...vals);
    const pHi = quantile(vals, 0.98);
    byId('h-heat-shift').textContent = 'Lõpphind';
    setText('heat-note', '');
    drawHeat(box, {
      rows, value: c => c.hind, color: seq(C.cat.punane || C.grid, pLo, pHi), cellH: 12, tip: tipDay,
      legend: { stops: Array.from({ length: 7 }, (_, i) => pLo + (pHi - pLo) * i / 6), left: `${NF.d0.format(pLo)} s/kWh`, right: `≥ ${NF.d0.format(pHi)} s/kWh`,
        aria: `Lõpphind päeva ja kellaaja järgi, ${NF.d1.format(pLo)} kuni ${NF.d1.format(Math.max(...vals))} s/kWh.` }
    });
  } else {
    const vals = byDay.flatMap(r => r.cells.map(c => (c.nihe != null ? Math.abs(c.nihe) : null)));
    const mx = quantile(vals, 0.95) || 1;
    const div = v => mixColor(v >= 0 ? C.grid : C.battery, C.plot, 0.06 + 0.89 * Math.min(1, Math.abs(v) / mx));
    byId('h-heat-shift').textContent = 'Ost võrgust miinus tarbimine';
    setText('heat-note', 'pluss: aku laeb võrgust · miinus: aku katab tarbimist');
    drawHeat(box, {
      rows, value: c => c.nihe, color: div, cellH: 12, tip: tipDay,
      legend: { stops: Array.from({ length: 7 }, (_, i) => mx * (i - 3) / 3), left: `≤ −${NF.d0.format(mx)} kW`, mid: '0', right: `≥ +${NF.d0.format(mx)} kW`,
        aria: `Ost võrgust miinus tarbimine päeva ja kellaaja järgi, kuni ±${NF.d0.format(mx)} kW.` }
    });
  }
}

const DRAW = { kasu: drawKasu, kuud: drawKuud, dets: drawDets, ost: drawOst, myyk: drawMyyk, aku: drawAku, kaart: drawKaart };

function drawSection(id) {
  if (!C || !state.loadedAt || !DRAW[id]) return;
  try {
    DRAW[id]();
  } catch (error) {
    console.error(`Graafik „${id}“ ebaõnnestus:`, error);
  }
}

/** Soojuskaardid ja kitsa ekraani sildid joonistatakse uuesti, kui kaardi laius muutub. */
function setupResize() {
  if (typeof ResizeObserver !== 'function') return;
  const last = new Map();
  let timer = 0;
  const observer = new ResizeObserver(entries => {
    let changed = false;
    for (const entry of entries) {
      const w = Math.round(entry.contentRect.width);
      if (last.get(entry.target) !== w) { last.set(entry.target, w); changed = true; }
    }
    if (!changed) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const saved = state.instant;
      state.instant = true;
      try { for (const id of ['kaart', 'ost', 'myyk']) if (state.drawn.has(id)) drawSection(id); } finally { state.instant = saved; }
    }, 150);
  });
  for (const id of ['section-kaart', 'section-ost', 'section-myyk']) observer.observe(byId(id));
}

function setupReveal() {
  const cards = [...document.querySelectorAll('.reveal')];
  const show = card => {
    card.classList.add('is-visible');
    const id = card.dataset.chart;
    if (id && !state.drawn.has(id)) { state.drawn.add(id); drawSection(id); }
  };
  if (typeof IntersectionObserver !== 'function' || !motion()) { cards.forEach(show); return; }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      show(entry.target);
      observer.unobserve(entry.target);
    }
  }, { threshold: 0.1 });
  cards.forEach(card => observer.observe(card));
}

/* ==========================================================================
   8. Teema, juhtnupud ja käivitus
   ========================================================================== */
function applyTheme(theme) {
  const dark = theme === 'dark' || (theme !== 'light' && Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches));
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  const button = byId('theme-toggle');
  const label = THEME_LABELS[theme] || THEME_LABELS.auto;
  button.setAttribute('aria-label', label);
  button.title = label;
  if (C) {   // uued värvid: graafikud joonistatakse ilma sisenemisanimatsioonita uuesti
    C = colors();
    if (chartsOk()) { Chart.defaults.color = C.muted; Chart.defaults.borderColor = C.hairline; }
    for (const chart of state.charts.values()) chart.destroy();
    state.charts.clear();
    state.instant = true;
    try {
      for (const id of state.drawn) drawSection(id);
    } finally {
      state.instant = false;
    }
  }
}

function initTheme() {
  try {
    state.theme = localStorage.getItem('kauge32_theme') || 'auto';
  } catch (error) { state.theme = 'auto'; }
  applyTheme(state.theme);
  const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  if (media && media.addEventListener) media.addEventListener('change', () => { if (state.theme === 'auto') applyTheme('auto'); });
  byId('theme-toggle').addEventListener('click', () => {
    state.theme = { auto: 'dark', dark: 'light', light: 'auto' }[state.theme] || 'auto';
    try { localStorage.setItem('kauge32_theme', state.theme); } catch (error) { /* salvestusruum keelatud */ }
    applyTheme(state.theme);
  });
}

function setupControls() {
  const onChange = (name, apply) => {
    for (const input of document.querySelectorAll(`input[name="${name}"]`)) input.addEventListener('change', () => { if (input.checked) apply(input.value); });
  };
  onChange('kasu-range', v => { state.kasuRange = Number(v); drawSection('kasu'); });
  onChange('heat-metric', v => { state.heatMetric = v; drawSection('kaart'); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - state.loadedAt > CONFIG.uuendusMinutites * MINUTE_MS) loadAll();
  });
}

async function init() {
  byId('footer-version').textContent = `v${APP_VERSION}`;   // „Lukusta leht“ nuppu näitab js/lukk.js
  setupChartDefaults();
  initTheme();
  setupControls();
  setupResize();
  setupReveal();
  await loadAll();
}

// start() on failis js/common.js (ootab Lukk.valmis() ja kutsub siis init())
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
