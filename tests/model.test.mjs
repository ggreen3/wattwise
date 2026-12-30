// Independent reference checks for the WattWise v2.1 scientific model.
// Run: node --test tests/model.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MODEL_VERSION, EMISSION_FACTORS, COOLING, INDEX_WEIGHTS,
  estimateServerWatts, coolingTowerWater, computeSample, validateComparison
} from '../model.js';

test('model version and standards-aligned constants', () => {
  assert.equal(MODEL_VERSION, '2.1.0');
  assert.equal(EMISSION_FACTORS.ke_epra_fy2425.factor, 0.055);
  assert.equal(EMISSION_FACTORS.ke_epra_h1_2025.factor, 0.05792);
  assert.equal(EMISSION_FACTORS.ke_epra_fy2425.gas, 'CO2');
  assert.equal(INDEX_WEIGHTS.energy + INDEX_WEIGHTS.carbon + INDEX_WEIGHTS.water, 1);
});

test('EPRA unit conversion: 0.055 tCO2/MWh == 0.055 kgCO2/kWh and emissions arithmetic', () => {
  // EPRA FY2024/25: 786,643.96 tCO2 / 14,384,041.20 MWh
  const derivedKgPerMWh = (786643.96 * 1000) / 14384041.20;
  const derivedKgPerKWh = derivedKgPerMWh / 1000; // tCO2/MWh == kgCO2/kWh
  assert.ok(Math.abs(derivedKgPerKWh - 0.055) < 0.0005, `derived ${derivedKgPerKWh}`);
});

test('nonlinear server power curve: idle / peak / monotonic', () => {
  assert.equal(estimateServerWatts(0), 45);
  assert.equal(estimateServerWatts(1), 320);
  assert.ok(estimateServerWatts(0.5) > 45 && estimateServerWatts(0.5) < 320);
  assert.ok(estimateServerWatts(0.9) > estimateServerWatts(0.5));
});

test('cooling-tower water balance matches DOE/EPA worked example', () => {
  // HSM/DOE worked example: 5800 kW heat rejected = 5800 kWh in 1 h,
  // E = 5800 * 1.5 = 8700 L/h; C=4 -> B=8700/3=2900; M=11600 L/h.
  const r = coolingTowerWater({ heatRejectedKWh: 5800, cycles: 4, driftFraction: 0, circulationFlowLph: 0, intervalHours: 1 });
  assert.equal(r.valid, true);
  assert.ok(Math.abs(r.evaporationL - 8700) < 1e-6);
  assert.ok(Math.abs(r.blowdownL - 2900) < 1e-6);
  assert.ok(Math.abs(r.makeupL - 11600) < 1e-6);
  assert.ok(Math.abs(r.consumptionL - 8700) < 1e-6);
  assert.ok(Math.abs(r.dischargeL - 2900) < 1e-6);
});

test('cooling-tower drift uses circulation volume over the interval (not flow rate)', () => {
  // Cross-check with US DOE/EPA balance at 2400 kJ/kg (1.5 L/kWh of heat):
  // 1000 gpm circulation ≈ 227,124.7 L/h; drift fraction 0.0002 -> D = 45.42 L/h.
  // Heat rejected 1929.2 kWh -> E = 1929.2 * 1.5 = 2893.8 L/h.
  // B + D = E/(C-1) = 964.6 -> B = 919.18 ; M = E + B + D = 3858.4 L/h.
  const gpmToLph = 3.785411784 * 60;
  const r = coolingTowerWater({
    heatRejectedKWh: 1929.2, cycles: 4, driftFraction: 0.0002,
    circulationFlowLph: 1000 * gpmToLph, intervalHours: 1
  });
  assert.equal(r.valid, true);
  assert.ok(Math.abs(r.evaporationL - 2893.8) < 0.5, `E=${r.evaporationL}`);
  assert.ok(Math.abs(r.driftL - 45.4249) < 0.01, `D=${r.driftL}`);
  assert.ok(Math.abs(r.blowdownL - 919.1751) < 0.5, `B=${r.blowdownL}`);
  assert.ok(Math.abs(r.makeupL - 3858.4) < 0.6, `M=${r.makeupL}`);
  assert.ok(Math.abs(r.makeupL - (r.evaporationL + r.blowdownL + r.driftL)) < 1e-9);
});

test('circulation volume scales with interval (0.5 h at 10,000 L/h -> 5000 L)', () => {
  const r5000 = coolingTowerWater({ heatRejectedKWh: 10, cycles: 4, driftFraction: 0.00005, circulationFlowLph: 10000, intervalHours: 0.5 });
  // V = 5000 L -> D = 0.25 L (matches ChatGPT's worked check)
  assert.ok(Math.abs(r5000.driftL - 0.25) < 1e-9, `D=${r5000.driftL}`);
});

test('physically inconsistent drift > E/(C-1) is flagged, NOT silently clamped', () => {
  const r = coolingTowerWater({ heatRejectedKWh: 1, cycles: 8, driftFraction: 0.05, circulationFlowLph: 10000, intervalHours: 1 });
  assert.equal(r.valid, false);
  assert.match(r.reason, /Drift exceeds/);
  assert.equal(r.makeupL, null);
});

test('cycles <= 1 is rejected', () => {
  const r = coolingTowerWater({ heatRejectedKWh: 10, cycles: 1, driftFraction: 0, circulationFlowLph: 0 });
  assert.equal(r.valid, false);
});

test('air-cooled produces zero modelled cooling water', () => {
  const s = computeSample({ itWatts: 1000, pue: 1.3, gridFactor: 0.055, cooling: 'air', cycles: 4 });
  assert.equal(s.water.valid, true);
  assert.equal(s.water.makeupL, 0);
  assert.equal(s.wueWithdrawal, 0);
});

test('CUE location = PUE x grid EF, carbon = facility kWh x grid EF (ISO/IEC 30134-8)', () => {
  const s = computeSample({ itWatts: 1000, pue: 1.30, gridFactor: 0.055, cooling: 'air', intervalHours: 1 });
  assert.ok(Math.abs(s.itKWh - 1.0) < 1e-9);
  assert.ok(Math.abs(s.facilityKWh - 1.30) < 1e-9);
  assert.ok(Math.abs(s.cueLocation - 1.30 * 0.055) < 1e-12);
  assert.ok(Math.abs(s.carbonKg - 1.30 * 0.055) < 1e-12);
});

test('market-based CUE and renewable share proxy stay independent of location-based CUE', () => {
  const s = computeSample({ itWatts: 1000, pue: 1.3, gridFactor: 0.055, marketFactor: 0.02,
    renewableShare: 0.9, cooling: 'air', intervalHours: 1 });
  assert.ok(Math.abs(s.cueLocation - 0.0715) < 1e-12);
  assert.ok(Math.abs(s.cueMarket - 0.026) < 1e-12);
  assert.equal(s.renewableShareProxy, 0.9);
  // Location-based CUE is NOT reduced by renewable share.
  assert.ok(Math.abs(s.cueLocation - 1.3 * 0.055) < 1e-12);
});

test('WUE = site water / IT energy (ISO/IEC 30134-9)', () => {
  // 5800 kWh heat rejected in 1 h needs 5800 kWh facility energy;
  // IT energy = 1000 kWh -> pue = 5.8, itWatts = 1,000,000 W.
  const s = computeSample({ itWatts: 1000000, pue: 5.8, gridFactor: 0.055, cooling: 'tower',
    cycles: 4, driftFraction: 0, circulationFlowLph: 0, intervalHours: 1 });
  assert.ok(Math.abs(s.water.withdrawalL - 11600) < 1e-6);
  assert.ok(Math.abs(s.wueWithdrawal - 11600 / 1000) < 1e-9);
  assert.ok(Math.abs(s.wueConsumption - 8700 / 1000) < 1e-9);
});

test('component scores are shown independently and index only when water is valid', () => {
  const ok = computeSample({ itWatts: 1000, pue: 1.2, gridFactor: 0.055, cooling: 'tower', cycles: 4 });
  assert.equal(ok.scores.energy, 80);
  assert.equal(ok.scores.carbon, 93); // CUE = 1.2 * 0.055 = 0.066 -> (1-0.066)*100 = 93
  assert.equal(typeof ok.index, 'number');
  const bad = computeSample({ itWatts: 1000, pue: 1.2, gridFactor: 0.055, cooling: 'tower',
    cycles: 8, driftFraction: 0.05, circulationFlowLph: 10000 });
  assert.equal(bad.water.valid, false);
  assert.equal(bad.scores.water, null);
  assert.equal(bad.index, null);
});

test('energy/job, carbon/job, jobs/kWh use completed jobs', () => {
  const s = computeSample({ itWatts: 1000, pue: 1.3, gridFactor: 0.055, cooling: 'air',
    intervalHours: 1, jobsPerInterval: 200 });
  assert.ok(Math.abs(s.energyPerJob - 0.005) < 1e-12);
  assert.ok(Math.abs(s.carbonPerJob - (0.0715 / 200)) < 1e-12);
  assert.ok(Math.abs(s.jobsPerKWh - 200) < 1e-9);
});

test('validation gate: boundary mismatch returns invalid with reason', () => {
  const r = validateComparison({ estimated: 180, measured: 110,
    boundaryEstimated: 'cpu_package', boundaryMeasured: 'chassis' });
  assert.equal(r.valid, false);
  assert.match(r.reason, /boundaries/);
  assert.equal(r.biasPct, null);
});

test('validation: signed bias, relative error, MAE over aligned pairs', () => {
  const history = [
    { estimated: 120, measured: 100, unit: 'W', boundaryEstimated: 'chassis', boundaryMeasured: 'chassis', intervalEstimated: 1, intervalMeasured: 1 },
    { estimated: 90, measured: 100, unit: 'W', boundaryEstimated: 'chassis', boundaryMeasured: 'chassis', intervalEstimated: 1, intervalMeasured: 1 }
  ];
  const r = validateComparison({ estimated: 120, measured: 100,
    boundaryEstimated: 'chassis', boundaryMeasured: 'chassis',
    intervalEstimated: 1, intervalMeasured: 1, history });
  assert.equal(r.valid, true);
  assert.ok(Math.abs(r.biasPct - 20) < 1e-9);
  assert.ok(Math.abs(r.relativeErrorPct - 20) < 1e-9);
  assert.ok(Math.abs(r.mae - 15) < 1e-9);
});

test('validation: zero measured reference returns N/A, no divide-by-zero', () => {
  const r = validateComparison({ estimated: 50, measured: 0,
    boundaryEstimated: 'chassis', boundaryMeasured: 'chassis' });
  assert.equal(r.valid, false);
  assert.match(r.reason, /zero/);
  assert.equal(r.absoluteDifference, 50);
});
