import {
  MODEL_VERSION, EMISSION_FACTORS, COOLING, THRESHOLDS, STANDARDS,
  estimateServerWatts, computeSample, validateComparison
} from './model.js';

const $ = (id) => document.getElementById(id);
const SAMPLE_MS = 1000;
const MAX_POINTS = 60;

const state = {
  servers: 4, load: 55, pue: 1.30, grid: 'ke_epra_fy2425', customFactor: 0.10,
  cooling: 'tower', cycles: 4.0, driftFrac: 0.00005, circLph: 2000,
  jobs: 0, marketFactor: null, refShare: 0,
  weights: { energy: 30, carbon: 40, water: 30 },
  series: [], validationHistory: [], experiments: [],
  energyToday: 0, carbonToday: 0, waterToday: 0, lastTick: Date.now(),
  agent: { url: 'http://localhost:8765', paired: false, token: null, origin: null, data: null },
  current: null
};

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function fmt(n, d = 0) { return Number.isFinite(n) ? Number(n).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }) : '--'; }
function toast(msg) { const e = $('toast'); e.textContent = msg; e.classList.remove('hidden'); clearTimeout(toast._t); toast._t = setTimeout(() => e.classList.add('hidden'), 3400); }

function gridInfo() {
  return state.grid === 'custom'
    ? { label: 'Custom', factor: state.customFactor, gas: 'CO2e', basis: 'user-entered', source: 'User-supplied factor', year: 'user' }
    : EMISSION_FACTORS[state.grid] || EMISSION_FACTORS.ke_epra_fy2425;
}

function computeTick() {
  const now = Date.now();
  const dt = Math.min(5, (now - state.lastTick) / 1000);
  state.lastTick = now;
  const wave = Math.sin(now / 9000) * 0.08 + Math.sin(now / 2300) * 0.04;
  const effLoad = clamp(state.load / 100 + wave + (Math.random() - 0.5) * 0.03, 0, 1);
  const estimatedIT = estimateServerWatts(effLoad) * state.servers;

  let itWatts = estimatedIT;
  let itSource = 'estimated';
  let coverage = null;
  if (state.agent.paired && state.agent.data && Number.isFinite(state.agent.data.it_watts)) {
    itWatts = state.agent.data.it_watts;
    itSource = 'telemetry-derived';
    coverage = state.agent.data.coverage;
  }
  const gi = gridInfo();
  const s = computeSample({
    itWatts, pue: state.pue, gridFactor: gi.factor, cooling: state.cooling,
    cycles: state.cycles, driftFraction: state.driftFrac,
    circulationFlowLph: state.circLph, intervalHours: dt / 3600,
    renewableShare: state.refShare, marketFactor: state.marketFactor,
    itSource, jobsPerInterval: state.jobs
  });
  s.t = now; s.dt = dt; s.estimatedIT = estimatedIT; s.coverage = coverage;
  s.factorInfo = gi; s.index = computeWeightedIndex(s);
  state.current = s;
  state.energyToday += s.itKWh;
  state.carbonToday += s.carbonKg;
  if (s.water.valid) state.waterToday += s.water.withdrawalL;
  state.series.push(s);
  if (state.series.length > MAX_POINTS) state.series.shift();
  return s;
}

function computeWeightedIndex(s) {
  const total = state.weights.energy + state.weights.carbon + state.weights.water;
  if (!total || s.scores.water == null || s.scores.energy == null || s.scores.carbon == null) return null;
  return Math.round((state.weights.energy * s.scores.energy +
    state.weights.carbon * s.scores.carbon + state.weights.water * s.scores.water) / total);
}

function render(s) {
  const live = s.itSource === 'telemetry-derived';
  $('sourceBadge').textContent = live ? 'TELEMETRY' : 'ESTIMATED';
  $('sourceBadge').className = 'pill ' + (live ? 'pill-live' : 'pill-est');
  $('itSourceTag').textContent = live ? 'TELEMETRY' : 'EST';
  $('itSourceTag').className = 'tag ' + (live ? 'tag-real' : 'tag-est');
  $('freshnessText').textContent = live ? 'Local agent · ' + (s.coverage || 'telemetry') : 'Estimation model · declared ±25%';

  $('itVal').textContent = fmt(s.itWatts);
  $('itUncertainty').textContent = live
    ? 'Coverage: ' + (s.coverage || 'unknown')
    : '±' + fmt(s.uncertaintyWatts) + ' W declared assumption';
  $('facVal').textContent = fmt(s.facilityWatts);
  $('overheadSub').textContent = fmt(s.overheadWatts) + ' W overhead × iPUE ' + s.pue.toFixed(2);
  $('carbonVal').textContent = fmt(s.carbonKg * 3600 / Math.max(0.001, s.dt), 3);
  $('carbonSub').textContent = 'CUE ' + s.cueLocation.toFixed(4) + ' kgCO₂/kWh · ' + fmt(state.carbonToday, 3) + ' kg today';
  $('waterVal').textContent = s.water.valid ? fmt(s.water.withdrawalL * 3600 / Math.max(0.001, s.dt), 2) : '--';
  $('waterSub').textContent = s.water.valid ? 'Site make-up · ' + fmt(state.waterToday, 1) + ' L today' : 'Model invalid';

  $('itBar').style.width = clamp(s.itWatts / (320 * state.servers) * 100, 3, 100) + '%';
  $('facBar').style.width = clamp(s.facilityWatts / (320 * state.servers * 2) * 100, 3, 100) + '%';
  $('carbonBar').style.width = clamp(s.cueLocation / 0.3 * 100, 3, 100) + '%';
  $('waterBar').style.width = s.water.valid ? clamp(s.wueWithdrawal / 2.5 * 100, 3, 100) + '%' : '0%';

  const invalid = $('waterInvalid');
  if (!s.water.valid) { invalid.textContent = 'Water model invalid: ' + s.water.reason; invalid.classList.remove('hidden'); }
  else invalid.classList.add('hidden');

  $('chartSub').textContent = live
    ? 'Rolling 60 s · IT from local telemetry, facility/water/carbon modelled'
    : 'Rolling 60 s · estimated IT power + modelled facility/water/carbon';

  $('scoreEnergy').textContent = s.scores.energy;
  $('scoreCarbon').textContent = s.scores.carbon;
  $('scoreWater').textContent = s.scores.water == null ? '--' : s.scores.water;
  $('fillEnergy').style.width = s.scores.energy + '%';
  $('fillCarbon').style.width = s.scores.carbon + '%';
  $('fillWater').style.width = (s.scores.water || 0) + '%';
  $('kpiPue').textContent = 'iPUE ' + s.pue.toFixed(2);
  $('kpiCue').textContent = 'CUE ' + s.cueLocation.toFixed(4) + ' kg/kWh';
  $('kpiWue').textContent = 'WUE ' + (s.water.valid ? s.wueWithdrawal.toFixed(3) : '--') + ' L/kWh';
  $('indexVal').textContent = s.index == null ? 'N/A' : s.index;

  const w = s.water;
  $('waterBreakdown').innerHTML = w.valid
    ? '<b>Modelled cooling-tower make-up water (site withdrawal):</b> ' + fmt(w.withdrawalL, 2) + ' L/interval<br>' +
      '· Evaporation: ' + fmt(w.evaporationL, 2) + ' L · Drift: ' + fmt(w.driftL, 3) + ' L · Blowdown (discharge): ' + fmt(w.blowdownL, 2) + ' L<br>' +
      '· Site consumption/loss (E+D): ' + fmt(w.consumptionL, 2) + ' L · WUE withdrawal: ' + s.wueWithdrawal.toFixed(3) + ' · WUE consumption: ' + s.wueConsumption.toFixed(3) + ' L/kWh'
    : '<b>Water comparison invalid:</b> ' + w.reason;

  $('mCueLoc').textContent = s.cueLocation.toFixed(4) + ' kgCO₂/kWh';
  $('mCueMkt').textContent = s.cueMarket == null ? 'Not set' : s.cueMarket.toFixed(4) + ' kgCO₂e/kWh';
  $('mRef').textContent = (s.renewableShareProxy * 100).toFixed(0) + '% (teaching proxy)';

  const gi = s.factorInfo;
  $('factorSource').innerHTML = '<b>' + gi.label + '</b> · ' + gi.factor + ' kg' + gi.gas + '/kWh · ' +
    gi.basis + ' · ' + gi.year + ' · ' + gi.source + (gi.url ? ' (<a href="' + gi.url + '" target="_blank" rel="noopener">source</a>)' : '') +
    '<br>T&amp;D losses and CO₂e conversion are not applied.';

  const jm = $('jobMetrics');
  if (s.energyPerJob != null) {
    jm.classList.remove('hidden');
    jm.innerHTML = '<b>Computational productivity (completed jobs):</b> ' + fmt(s.energyPerJob * 1000, 2) +
      ' Wh/job · ' + fmt(s.carbonPerJob * 1000, 3) + ' gCO₂/job · ' + fmt(s.jobsPerKWh, 1) + ' jobs/kWh';
  } else jm.classList.add('hidden');

  renderValidation(s);
  renderProvenance(s);
  drawChart();
}

function renderValidation(s) {
  const box = $('validationResult');
  if (!state.agent.paired || !Number.isFinite(state.agent.data?.it_watts)) {
    box.className = 'validation-box';
    box.innerHTML = 'Connect the agent to enable boundary-checked Model Validation.';
    return;
  }
  const measured = state.agent.data.it_watts;
  const r = validateComparison({
    estimated: s.estimatedIT, measured,
    boundaryEstimated: 'IT (servers × load model)',
    boundaryMeasured: 'agent coverage: ' + (state.agent.data.coverage || 'unknown'),
    intervalEstimated: s.dt, intervalMeasured: 1,
    history: state.validationHistory
  });
  if (!r.valid) {
    box.className = 'validation-box invalid';
    box.innerHTML = '<b>Comparison invalid</b><br>' + r.reason +
      '<br>We never present a misleading accuracy number when boundaries or intervals differ.';
    return;
  }
  state.validationHistory.push({ estimated: s.estimatedIT, measured, unit: 'W',
    boundaryEstimated: 'IT (servers × load model)', boundaryMeasured: 'agent coverage: ' + (state.agent.data.coverage || 'unknown'),
    intervalEstimated: s.dt, intervalMeasured: 1 });
  if (state.validationHistory.length > 200) state.validationHistory.shift();
  box.className = 'validation-box';
  box.innerHTML = '<div class="vbig">' + fmt(r.biasPct, 1) + '% signed bias</div>' +
    'Relative error ' + fmt(r.relativeErrorPct, 1) + '% · MAE ' + fmt(r.mae, 1) + ' W over ' + r.n + ' aligned pair(s)<br>' +
    'Estimated IT ' + fmt(s.estimatedIT) + ' W vs telemetry ' + fmt(measured) + ' W.<br>' +
    '<span style="color:var(--dim)">RAPL/GPU/IPMI readings are telemetry-derived, not calibrated external wall meters. A divergence may reflect different measurement boundaries rather than an error.</span>';
}

function renderProvenance(s) {
  const gi = s.factorInfo;
  const rows = [
    ['IT power', s.itSource === 'telemetry-derived'
      ? 'Telemetry-derived · ' + (s.coverage || 'agent') + ' · ' + fmt(s.itWatts) + ' W'
      : 'Estimated · ' + estimateServerWatts(state.load / 100).toFixed(1) + ' W/server × ' + state.servers + ' · ±25% declared'],
    ['Facility power', 'Derived · iPUE ' + s.pue.toFixed(2) + ' (interval estimate, not annual ISO PUE)'],
    ['Carbon', 'Derived · ' + gi.factor + ' kg' + gi.gas + '/kWh · ' + gi.basis + ' · ' + gi.year + ' · ' + gi.source],
    ['Water', s.water.valid ? 'Modelled · DOE/EPA cooling balance · ' + s.coolingLabel + ' · site boundary' : 'Invalid · ' + s.water.reason],
    ['Standards', 'ISO/IEC 30134-2:2026 · -3:2016 · -8:2022 · -9:2022'],
    ['Model version', MODEL_VERSION + ' · browser-local, not institutional monitoring']
  ];
  $('provTable').innerHTML = rows.map(([k, v]) => '<div class="prov-row"><b>' + k + '</b><span>' + v + '</span></div>').join('');
}

function drawChart() {
  const cv = $('chart');
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = '#1a2434'; ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) { const y = h / 4 * i; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  const data = state.series;
  if (data.length < 2) return;
  const maxF = Math.max(100, ...data.map(d => d.facilityWatts)) * 1.15;
  const maxC = Math.max(0.01, ...data.map(d => d.carbonKg / Math.max(0.001, d.dt) * 3600)) * 1.15;
  const maxW = Math.max(0.5, ...data.map(d => d.water.valid ? d.water.withdrawalL / Math.max(0.001, d.dt) * 3600 : 0)) * 1.15;
  const pad = 8, innerH = h - pad * 2;
  function line(fn, max, color) {
    ctx.beginPath();
    data.forEach((d, i) => {
      const x = i / (MAX_POINTS - 1) * w;
      const y = h - pad - (Math.min(fn(d), max) / max) * innerH;
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();
  }
  line(d => d.facilityWatts, maxF, '#3b9eff');
  line(d => d.carbonKg / Math.max(0.001, d.dt) * 3600, maxC, '#f5a623');
  line(d => d.water.valid ? d.water.withdrawalL / Math.max(0.001, d.dt) * 3600 : 0, maxW, '#39d98a');
}

function tick() { const s = computeTick(); render(s); saveHistoryDebounced(s); }

/* IndexedDB history (browser-local, explicitly not an institutional DB) */
let db = null;
function openDB() {
  return new Promise(res => {
    if (!('indexedDB' in window)) return res(null);
    const r = indexedDB.open('wattwise-history', 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('samples')) r.result.createObjectStore('samples', { autoIncrement: true }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => res(null);
  });
}
let histBuf = [];
function saveHistoryDebounced(s) {
  histBuf.push({ ts: s.t, it_watts: s.itWatts, facility_watts: s.facilityWatts, pue: s.pue,
    cue: s.cueLocation, wue: s.wueWithdrawal, water_makeup_l: s.water.valid ? s.water.withdrawalL : null,
    carbon_kg: s.carbonKg, source: s.itSource, factor: s.factorInfo.factor,
    factor_source: s.factorInfo.source, factor_year: s.factorInfo.year, model_version: MODEL_VERSION });
  if (histBuf.length >= 10) flushHistory();
}
function flushHistory() {
  if (!db || !histBuf.length) return;
  const tx = db.transaction('samples', 'readwrite');
  const store = tx.objectStore('samples');
  histBuf.forEach(x => store.put(x));
  histBuf = [];
  tx.oncomplete = updateRecordCount;
}
function updateRecordCount() {
  if (!db) return;
  const r = db.transaction('samples').objectStore('samples').count();
  r.onsuccess = () => { $('recordCount').textContent = 'Browser-local history: ' + r.result + ' samples (IndexedDB).'; };
}

/* Provenance-rich CSV export */
function csvCell(v) { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function exportCSV() {
  const s = state.current; if (!s) return;
  const cols = ['timestamp','interval_s','measurement_type','sensor_or_model','units','value','coverage',
    'pue_interval','cue_location_kg_per_kwh','wue_withdrawal_L_per_kwh','grid_factor','grid_gas',
    'grid_basis','grid_source','grid_year','model_version','notes'];
  const rows = [
    [new Date(s.t).toISOString(), s.dt.toFixed(1), s.itSource, s.itSource === 'telemetry-derived' ? (s.coverage || 'local agent') : 'server_load_curve', 'W', s.itWatts.toFixed(1), s.coverage || 'IT (estimated)', s.pue.toFixed(3), s.cueLocation.toFixed(5), s.wueWithdrawal.toFixed(4), s.factorInfo.factor, s.factorInfo.gas, s.factorInfo.basis, s.factorInfo.source, s.factorInfo.year, MODEL_VERSION, s.itSource === 'estimated' ? 'declared +/-25% modelling assumption' : 'telemetry-derived, not calibrated wall power'],
    [new Date(s.t).toISOString(), s.dt.toFixed(1), 'derived', 'facility_power = IT * iPUE', 'W', s.facilityWatts.toFixed(1), 'facility', s.pue.toFixed(3), s.cueLocation.toFixed(5), s.wueWithdrawal.toFixed(4), s.factorInfo.factor, s.factorInfo.gas, s.factorInfo.basis, s.factorInfo.source, s.factorInfo.year, MODEL_VERSION, 'interval PUE estimate (iPUE-style), not annual ISO PUE'],
    [new Date(s.t).toISOString(), s.dt.toFixed(1), 'derived', 'carbon = facility_kWh * grid_factor', 'kgCO2', s.carbonKg.toFixed(6), 'facility', s.pue.toFixed(3), s.cueLocation.toFixed(5), s.wueWithdrawal.toFixed(4), s.factorInfo.factor, s.factorInfo.gas, s.factorInfo.basis, s.factorInfo.source, s.factorInfo.year, MODEL_VERSION, 'T&D losses not applied'],
    [new Date(s.t).toISOString(), s.dt.toFixed(1), 'modelled', 'DOE/EPA cooling-tower solids balance', 'L', s.water.valid ? s.water.withdrawalL.toFixed(4) : 'invalid', 'site cooling-tower makeup', s.pue.toFixed(3), s.cueLocation.toFixed(5), s.wueWithdrawal.toFixed(4), s.factorInfo.factor, s.factorInfo.gas, s.factorInfo.basis, s.factorInfo.source, s.factorInfo.year, MODEL_VERSION, s.water.valid ? ('E=' + s.water.evaporationL.toFixed(2) + '; D=' + s.water.driftL.toFixed(3) + '; B=' + s.water.blowdownL.toFixed(2)) : s.water.reason]
  ];
  const csv = [cols, ...rows].map(r => r.map(csvCell).join(',')).join('\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'wattwise-provenance-' + Date.now() + '.csv'; a.click(); URL.revokeObjectURL(a.href);
  toast('Exported provenance CSV');
}
function exportReport() {
  const s = state.current; if (!s) return;
  const lines = [
    'WattWise Scientific Experiment Report · v' + MODEL_VERSION,
    'Generated: ' + new Date().toISOString(),
    'Standards: ISO/IEC 30134-2:2026, -3:2016(+Amd2018), -8:2022, -9:2022',
    'NOTE: Illustrative teaching instrument; not ISO certified; browser-local history only.',
    '', 'LIVE READING',
    'IT power: ' + fmt(s.itWatts, 1) + ' W (' + s.itSource + ', coverage ' + (s.coverage || 'IT model') + ')',
    'Facility power: ' + fmt(s.facilityWatts, 1) + ' W · interval PUE estimate: ' + s.pue.toFixed(3),
    'Carbon: ' + fmt(s.carbonKg * 3600 / Math.max(0.001, s.dt), 3) + ' kg/h · CUE_location: ' + s.cueLocation.toFixed(5) + ' kgCO2/kWh',
    'Grid factor: ' + s.factorInfo.factor + ' kg' + s.factorInfo.gas + '/kWh (' + s.factorInfo.basis + ', ' + s.factorInfo.source + ', ' + s.factorInfo.year + ')',
    'Water: ' + (s.water.valid ? 'makeup ' + fmt(s.water.withdrawalL, 2) + ' L/interval; E=' + fmt(s.water.evaporationL, 2) + ', D=' + fmt(s.water.driftL, 3) + ', B=' + fmt(s.water.blowdownL, 2) + '; WUE ' + s.wueWithdrawal.toFixed(4) + ' L/kWh' : 'INVALID: ' + s.water.reason),
    'Teaching scores: energy ' + s.scores.energy + ', carbon ' + s.scores.carbon + ', water ' + (s.scores.water ?? 'N/A') + ', index ' + (s.index ?? 'N/A'),
    '', 'SCOPE & BOUNDARY',
    'Included: IT electricity, cooling/facility electricity via PUE, modelled site cooling-tower water, location-based grid CO2.',
    'Excluded: embodied hardware, refrigerant leakage, hardware disposal, off-site/source power-generation water, humidification, leaks.'
  ];
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain' }));
  a.download = 'wattwise-report-' + Date.now() + '.txt'; a.click(); URL.revokeObjectURL(a.href);
  toast('Exported experiment report');
}

/* Experiments */
const EXPERIMENTS = [
  { n: '01', title: 'Workload experiment', q: 'Does doubling computational workload double electricity consumption?',
    desc: 'Start at 20% load, then raise to 90%. The nonlinear 45→320 W curve shows idle draw and non-proportionality.',
    apply: () => { setVal('servers', 5); setVal('load', 20); setVal('pue', 150); $('cooling').value = 'air'; $('cooling').dispatchEvent(new Event('change')); toast('Preset: 5 servers, 20% load, PUE 1.50, air cooling'); } },
  { n: '02', title: 'Geography experiment', q: 'Same workload, different grid — what changes?',
    desc: 'Hold everything constant and switch the grid factor from Kenya EPRA (0.055) to South Africa (0.90). Energy is unchanged; CO₂ changes ~16×.',
    apply: () => { $('grid').value = 'za'; $('grid').dispatchEvent(new Event('change')); toast('Grid set to South Africa (0.90 kgCO₂/kWh)'); } },
  { n: '03', title: 'Cooling experiment', q: 'Can a facility improve PUE while increasing water use?',
    desc: 'Compare air-cooled (WUE 0, higher mechanical cooling power) with cooling tower (lower PUE, higher WUE). Neither is a universal winner.',
    apply: () => { $('cooling').value = 'tower'; $('cooling').dispatchEvent(new Event('change')); setVal('pue', 120); toast('Cooling tower + PUE 1.20 — watch WUE rise'); } },
  { n: '04', title: 'Estimated vs measured', q: 'Where does the model diverge from real sensors?',
    desc: 'Run the estimation alongside the authenticated local agent. Model Validation shows signed bias, relative error and MAE with boundary checks.',
    apply: () => { switchTab('validation'); toast('Pair the local agent to enable Model Validation'); } }
];
function renderExperiments() {
  $('expGrid').innerHTML = EXPERIMENTS.map((e, i) =>
    '<article class="exp-card"><div class="enum">EXPERIMENT ' + e.n + '</div><h2>' + e.title + '</h2>' +
    '<p><b>' + e.q + '</b><br>' + e.desc + '</p><button class="btn btn-primary btn-sm" data-exp="' + i + '">Load setup</button></article>').join('');
  $('expGrid').querySelectorAll('[data-exp]').forEach(b => b.onclick = () => EXPERIMENTS[+b.dataset.exp].apply());
}
function renderExpRecords() {
  $('expRecords').innerHTML = state.experiments.length
    ? state.experiments.map((e, i) => '<div class="rec-row"><span>#' + (i + 1) + ' · ' + e.time + ' · ' + e.label + '</span><span>IT ' + fmt(e.it, 1) + ' W · iPUE ' + e.pue.toFixed(2) + ' · CUE ' + e.cue.toFixed(4) + ' · WUE ' + (e.wue ?? 'N/A') + '</span></div>').join('')
    : 'No snapshots yet.';
}

/* Agent pairing (user gesture → Chrome Local Network Access compatible) */
async function connectAgent() {
  state.agent.url = $('agentUrl').value.trim().replace(/\/$/, '');
  const el = $('agentStatus');
  el.className = 'agent-status'; el.textContent = 'Checking local agent…';
  try {
    const r = await fetch(state.agent.url + '/health', { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    $('pairRow').classList.remove('hidden');
    el.textContent = 'Agent reachable. Enter the 6-digit code printed in its terminal, then Pair.';
  } catch (e) {
    $('pairRow').classList.add('hidden');
    el.className = 'agent-status err';
    el.textContent = 'Agent unreachable (' + e.message + '). Run agent/agent.py on the Linux server, or keep using estimation mode.';
  }
}
async function pairAgent() {
  const code = $('pairCode').value.trim();
  const el = $('agentStatus');
  try {
    const r = await fetch(state.agent.url + '/pair', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'HTTP ' + r.status);
    state.agent.paired = true; state.agent.token = d.token;
    state.agent.origin = location.origin;
    $('pairRow').classList.add('hidden'); $('pairCode').value = '';
    el.className = 'agent-status ok';
    el.textContent = 'Paired with ' + d.agent + ' · authenticated session bound to ' + d.origin;
    pollAgent();
    toast('Authenticated telemetry session established');
  } catch (e) {
    el.className = 'agent-status err'; el.textContent = 'Pairing failed: ' + e.message;
  }
}
async function pollAgent() {
  if (!state.agent.paired) return;
  try {
    const r = await fetch(state.agent.url + '/telemetry', {
      headers: { Authorization: 'Bearer ' + state.agent.token }, cache: 'no-store'
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    state.agent.data = await r.json();
    const d = state.agent.data;
    $('sensorHealth').innerHTML = '<b>Sensor health:</b> coverage ' + (d.coverage || 'none') +
      ' · ' + (d.sensors || []).map(x => x.sensor + ' (' + x.status + ', ' + x.coverage + ')').join('; ');
  } catch (e) {
    state.agent.paired = false; state.agent.token = null; state.agent.data = null;
    $('agentStatus').className = 'agent-status err';
    $('agentStatus').textContent = 'Session lost (' + e.message + ') · fell back to estimation mode.';
    toast('Agent session lost — back to estimation');
  }
}

function setVal(id, v) { $(id).value = v; $(id).dispatchEvent(new Event('input')); }
function switchTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
}

function bindControls() {
  const link = (id, key, out, parse, fmtOut) => {
    const inp = $(id);
    const upd = () => { state[key] = parse(inp.value); if (out) $(out).textContent = fmtOut ? fmtOut(state[key]) : inp.value; };
    inp.addEventListener('input', upd); upd();
  };
  link('servers', 'servers', 'serversOut', Number);
  link('load', 'load', 'loadOut', Number, v => v + '%');
  link('pue', 'pue', 'pueOut', v => Number(v) / 100, v => v.toFixed(2));
  link('customFactor', 'customFactor', 'customFactorOut', v => Number(v) / 100, v => v.toFixed(3));
  link('cycles', 'cycles', 'cyclesOut', v => Number(v) / 10, v => v.toFixed(1));
  link('drift', 'driftFrac', 'driftOut', v => Number(v) / 100000, v => (Number(v) / 1000).toFixed(3) + '%');
  link('circ', 'circLph', 'circOut', Number, v => fmt(v));
  link('jobs', 'jobs', 'jobsOut', Number);
  link('mktFactor', 'marketFactor', 'mktFactorOut', v => Number(v) === 0 ? null : Number(v) / 100, v => Number(v) === 0 ? 'Not set' : v.toFixed(2));
  link('refShare', 'refShare', 'refOut', v => Number(v) / 100, v => v + '%');

  $('grid').addEventListener('change', e => {
    state.grid = e.target.value;
    $('customFactorField').classList.toggle('hidden', state.grid !== 'custom');
    $('factorOut').textContent = gridInfo().factor.toFixed(5).replace(/0+$/, '').replace(/\.$/, '');
  });
  $('cooling').addEventListener('change', e => {
    state.cooling = e.target.value;
    $('coolingInputs').classList.toggle('hidden', !COOLING[state.cooling].evaporative);
  });
  ['wEnergy', 'wCarbon', 'wWater'].forEach(id => $(id).addEventListener('input', () => {
    state.weights = { energy: +$('wEnergy').value, carbon: +$('wCarbon').value, water: +$('wWater').value };
    if (state.current) { state.current.index = computeWeightedIndex(state.current); render(state.current); }
  }));
  $('agentUrl').addEventListener('input', e => { state.agent.url = e.target.value.trim(); });

  document.querySelectorAll('.tab').forEach(t => t.onclick = () => switchTab(t.dataset.tab));
  $('connectBtn').onclick = connectAgent;
  $('pairBtn').onclick = pairAgent;
  $('pairCode').addEventListener('keydown', e => { if (e.key === 'Enter') pairAgent(); });
  $('exportBtn').onclick = exportCSV;
  $('exportReportBtn').onclick = exportReport;
  $('saveExpBtn').onclick = () => {
    const s = state.current; if (!s) return;
    state.experiments.push({ time: new Date().toLocaleTimeString(), label: state.cooling + ' / ' + state.grid,
      it: s.itWatts, pue: s.pue, cue: s.cueLocation, wue: s.water.valid ? s.wueWithdrawal : null });
    renderExpRecords(); toast('Snapshot saved');
  };
  $('clearExpBtn').onclick = () => { state.experiments = []; renderExpRecords(); };
  $('resetBtn').onclick = () => {
    ['servers:4','load:55','pue:130','customFactor:10','cycles:40','drift:5','circ:2000','jobs:0','mktFactor:0','refShare:0']
      .forEach(x => { const [id, v] = x.split(':'); setVal(id, v); });
    $('grid').value = 'ke_epra_fy2425'; $('grid').dispatchEvent(new Event('change'));
    $('cooling').value = 'tower'; $('cooling').dispatchEvent(new Event('change'));
    state.energyToday = state.carbonToday = state.waterToday = 0; state.series = [];
    toast('Reset to defaults');
  };
  $('importFile').addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const lines = (await f.text()).trim().split(/\r?\n/).slice(1);
      if (!lines.length) throw new Error('empty');
      toast('Imported ' + lines.length + ' provenance rows (view in CSV file)');
    } catch (err) { toast('Import note: ' + err.message); }
    e.target.value = '';
  });
}

function initPWA() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  let deferred = null;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; $('installBtn').classList.remove('hidden'); });
  $('installBtn').onclick = async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; deferred = null; $('installBtn').classList.add('hidden'); };
  window.addEventListener('appinstalled', () => $('installBtn').classList.add('hidden'));
}

function init() {
  $('kpiList').innerHTML = STANDARDS.map(x =>
    '<div class="kpi-card"><div class="kname"><span>' + x.kpi + '</span><span>' + x.ref + '</span></div>' +
    '<div class="knote">' + x.note + '</div></div>').join('');
  $('factorOut').textContent = gridInfo().factor;
  renderExperiments(); renderExpRecords();
  bindControls(); initPWA();
  openDB().then(d => { db = d; updateRecordCount(); });
  for (let i = 0; i < 12; i++) { state.lastTick = Date.now(); tick(); }
  setInterval(tick, SAMPLE_MS);
  setInterval(() => { pollAgent(); flushHistory(); }, 3000);
  window.addEventListener('resize', () => state.current && drawChart());
}
init();
