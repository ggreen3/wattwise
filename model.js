/* WattWise scientific model v2.1 — pure functions, no DOM, no side effects.
 * Calculations are separated from UI rendering so they can be verified
 * against independent reference calculations (see tests/model.test.mjs).
 */

export const MODEL_VERSION = '2.1.0';

// Latent heat of vaporisation approximation (kJ/kg) near cooling-tower conditions.
export const LATENT_HEAT_KJ_PER_KG = 2400;
// 1 kg of water ~= 1 litre.
export const KG_PER_L = 1;

// Dated, documented, generation-based CO2 emission factors (kg CO2 / kWh).
// EPRA factors are CO2-only, location-based, generation-based (not consumption-based,
// not CO2e). T&D losses are NOT added; a note is shown in the UI.
export const EMISSION_FACTORS = {
  ke_epra_fy2425: {
    label: 'Kenya — EPRA FY2024/25',
    factor: 0.055, gas: 'CO2', basis: 'location-based, generation-based',
    source: 'EPRA Energy & Petroleum Statistics Report, FY ended 30 June 2025, p.32',
    year: 'FY2024/25', url: 'http://www.epra.go.ke/sites/default/files/2025-09/Statistics-Report-June-2025-Web.pdf'
  },
  ke_epra_h1_2025: {
    label: 'Kenya — EPRA Jul–Dec 2025',
    factor: 0.05792, gas: 'CO2', basis: 'location-based, generation-based',
    source: 'EPRA Biannual Energy & Petroleum Statistics Report FY2025/26, p.25',
    year: 'Jul–Dec 2025', url: 'http://epra.go.ke/sites/default/files/2026-03/Biannual%20Statistics%20Report%202025-2026.pdf'
  },
  ng: { label: 'Nigeria', factor: 0.55, gas: 'CO2e', basis: 'location-based',
    source: 'IEA / Ember annual grid intensity (illustrative reference)', year: '2024' },
  za: { label: 'South Africa', factor: 0.90, gas: 'CO2e', basis: 'location-based',
    source: 'IEA / Ember annual grid intensity (illustrative reference)', year: '2024' },
  us: { label: 'United States', factor: 0.37, gas: 'CO2e', basis: 'location-based',
    source: 'EPA eGRID / Ember (illustrative reference)', year: '2024' },
  eu: { label: 'European Union', factor: 0.25, gas: 'CO2e', basis: 'location-based',
    source: 'Ember / ENTSO-E (illustrative reference)', year: '2024' },
  hydro: { label: 'Hydro-dominant teaching proxy', factor: 0.05, gas: 'CO2e',
    basis: 'illustrative teaching scenario', source: 'Illustrative scenario — not a national factor', year: 'n/a' }
};

// Cooling technologies. cop = coefficient of performance for the mechanical
// (non-evaporative) cooling path; evaporative = fraction of heat rejected via a
// cooling tower (the rest rejected by dry/sensible paths).
export const COOLING = {
  air:     { label: 'Air-cooled (dry, no evaporative tower)', cop: 3.2, evaporative: false },
  tower:   { label: 'Cooling tower (evaporative)',            cop: 4.2, evaporative: true  },
  chilled: { label: 'Chilled-water plant + tower',            cop: 3.6, evaporative: true  },
  hybrid:  { label: 'Hybrid (partial evaporative)',           cop: 3.9, evaporative: true, evapFraction: 0.5 }
};

export const SERVER_IDLE_W = 45;
export const SERVER_MAX_W = 320;
export const POWER_EXPONENT = 1.15;
// Declared modelling uncertainty for estimation mode (+/- fraction).
// This is a declared assumption, NOT a statistically validated confidence interval.
export const ESTIMATION_UNCERTAINTY = 0.25;

// Fixed, documented reference thresholds for TEACHING assessment scores
// (NOT ISO/IEC 30134 prescribed limits). Linear interpolation, clamped 0..100.
export const THRESHOLDS = {
  pue:  { best: 1.0, worst: 2.0 },   // lower is better
  cue:  { best: 0.0, worst: 1.0 },   // kg CO2e / kWh IT, lower is better
  wue:  { best: 0.0, worst: 2.5 }    // L / kWh IT, lower is better
};
export const INDEX_WEIGHTS = { energy: 0.30, carbon: 0.40, water: 0.30 };

// ISO/IEC 30134 references (standards register, checked 2026).
export const STANDARDS = [
  { kpi: 'PUE', ref: 'ISO/IEC 30134-2:2026', note: 'Published 16 Jan 2026; replaces 2016 edition. Standard PUE is a 12-month measurement; dashboard computes a live interval / interim PUE (iPUE-style).' },
  { kpi: 'REF', ref: 'ISO/IEC 30134-3:2016 (+ Amd 2018)', note: 'Dashboard reports electricity-only renewable share as a teaching proxy, not ISO-conformant REF.' },
  { kpi: 'CUE', ref: 'ISO/IEC 30134-8:2022', note: 'Location-based CUE = PUE x grid EF; market-based CUE reported separately.' },
  { kpi: 'WUE', ref: 'ISO/IEC 30134-9:2022', note: 'Site water / IT energy; 2nd edition in development.' }
];

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function scoreLowerIsBetter(value, best, worst) {
  if (value <= best) return 100;
  if (value >= worst) return 0;
  return Math.round(100 * (worst - value) / (worst - best));
}

/**
 * Estimate per-server IT power (W) from normalised load fraction (0..1).
 * P = P_idle + (P_max - P_idle) * load^1.15 — nonlinear: idle is ~14% of peak
 * here; servers idle at a substantial fraction of peak and power is not linear
 * with CPU utilisation.
 */
export function estimateServerWatts(loadFraction, idle = SERVER_IDLE_W, max = SERVER_MAX_W, exponent = POWER_EXPONENT) {
  const l = clamp(loadFraction, 0, 1);
  return idle + (max - idle) * Math.pow(l, exponent);
}

/**
 * Evaporative cooling-tower water balance (US DOE / EPA WaterSense).
 *
 * Inputs (all over the same interval `intervalHours`):
 *   heatRejectedKWh : thermal energy rejected at the tower (NOT cooling electrical input)
 *   cycles          : cycles of concentration C (>1)
 *   driftFraction   : drift as fraction of circulating volume (e.g. 0.00005 = 0.005%)
 *   circulationFlowLph : circulating water flow rate (L/h)
 *   intervalHours   : measurement interval (h)
 *
 * E = Q_rejected(kWh) * 3600 / 2400 kJ/kg / 1 kg-per-L   ~= 1.5 L per kWh heat
 * V_circulation = circulationFlowLph * intervalHours
 * D = driftFraction * V_circulation
 * B + D = E / (C - 1)   (full dissolved-solids balance)
 * B = E/(C-1) - D
 * M = E + B + D
 *
 * Returns { valid, reason, evaporationL, driftL, blowdownL, makeupL,
 *           consumptionL, withdrawalL, dischargeL }
 *   consumptionL = E + D (site water consumed/lost)
 *   withdrawalL  = M (makeup entering the tower)
 *   dischargeL   = B (blowdown leaving the system)
 * Assumption: drift water has the same dissolved-solids concentration as
 * circulating water; leaks/overflow/splash excluded; 2400 kJ/kg approximate.
 */
export function coolingTowerWater({
  heatRejectedKWh, cycles, driftFraction = 0.00005,
  circulationFlowLph = 0, intervalHours = 1
}) {
  if (!(heatRejectedKWh > 0)) {
    return { valid: true, zero: true, reason: null, evaporationL: 0, driftL: 0, blowdownL: 0,
      makeupL: 0, consumptionL: 0, withdrawalL: 0, dischargeL: 0 };
  }
  if (!(cycles > 1)) {
    return { valid: false, reason: 'Cycles of concentration must be greater than 1.',
      evaporationL: null, driftL: null, blowdownL: null, makeupL: null,
      consumptionL: null, withdrawalL: null, dischargeL: null };
  }
  const E = heatRejectedKWh * 3600 / LATENT_HEAT_KJ_PER_KG / KG_PER_L;
  const Vcirc = Math.max(0, circulationFlowLph) * Math.max(0, intervalHours);
  const D = clamp(driftFraction, 0, 1) * Vcirc;
  const allowance = E / (cycles - 1);

  // If drift exceeds the solids-balance allowance, the input combination is
  // physically inconsistent — do not clamp and present as valid.
  if (D > allowance + 1e-9) {
    return {
      valid: false,
      reason: 'Drift exceeds the available solids-balance allowance (E/(C−1)). Reduce circulation flow or drift fraction, or lower cycles of concentration.',
      evaporationL: E, driftL: D, blowdownL: null, makeupL: null,
      consumptionL: null, withdrawalL: null, dischargeL: null
    };
  }
  const B = allowance - D;
  const M = E + B + D;
  return {
    valid: true, zero: false, reason: null,
    evaporationL: E, driftL: D, blowdownL: B, makeupL: M,
    consumptionL: E + D, withdrawalL: M, dischargeL: B
  };
}

/**
 * Core instantaneous calculation. Pure.
 *
 * inputs:
 *   itWatts             IT equipment power (W) — measured or estimated
 *   pue                 facility power / IT power (interval PUE estimate)
 *   gridFactor          kg CO2(/e) per kWh, dated + sourced externally
 *   cooling             key of COOLING
 *   cycles, driftFraction, circulationFlowLph, intervalHours
 *   renewableShare      electricity-only renewable fraction 0..1 (teaching proxy)
 *   marketFactor        optional kg CO2e/kWh contractual factor (market-based CUE)
 *   itSource            'measured' | 'telemetry-derived' | 'estimated' | 'user-entered'
 *   jobsPerInterval     optional completed jobs
 */
export function computeSample(input) {
  const {
    itWatts, pue, gridFactor, cooling = 'tower', cycles = 4,
    driftFraction = 0.00005, circulationFlowLph = 0, intervalHours = 1,
    renewableShare = 0, marketFactor = null, itSource = 'estimated',
    jobsPerInterval = 0
  } = input;
  const c = COOLING[cooling] || COOLING.tower;
  const itKWh = (itWatts / 1000) * intervalHours;
  const facilityKWh = itKWh * pue;
  const facilityWatts = itWatts * pue;
  const overheadWatts = facilityWatts - itWatts;

  // ISO/IEC 30134-8: CUE = total facility CO2 emissions / IT energy.
  // Location-based, all-electric assumption: CUE = PUE * gridFactor.
  const cueLocation = pue * gridFactor;
  const cueMarket = marketFactor != null ? pue * marketFactor : null;
  // Teaching proxy for renewable share (NOT ISO-conformant REF).
  const renewableShareProxy = clamp(renewableShare, 0, 1);

  // Thermal energy rejected by the cooling system. The facility consumes
  // facilityKWh of electrical energy; ultimately ~all becomes heat. Cooling
  // removes a portion via the modelled cooling path (evaporative or dry).
  // Heat handled by the tower = facilityKWh * evaporative share.
  const evapShare = c.evaporative ? (c.evapFraction != null ? c.evapFraction : 1) : 0;
  const heatRejectedKWh = facilityKWh * evapShare;

  const water = coolingTowerWater({
    heatRejectedKWh, cycles, driftFraction, circulationFlowLph, intervalHours
  });
  // WUE (ISO/IEC 30134-9) = site water consumption (L) / IT energy (kWh).
  // Use make-up (site withdrawal) as the conservative headline if valid,
  // and also expose WUE on a consumption basis.
  const wueWithdrawal = water.valid && itKWh > 0 ? water.withdrawalL / itKWh : 0;
  const wueConsumption = water.valid && itKWh > 0 ? water.consumptionL / itKWh : 0;

  const carbonKg = facilityKWh * gridFactor;
  const scores = {
    energy: scoreLowerIsBetter(pue, THRESHOLDS.pue.best, THRESHOLDS.pue.worst),
    carbon: scoreLowerIsBetter(cueLocation, THRESHOLDS.cue.best, THRESHOLDS.cue.worst),
    water: water.valid ? scoreLowerIsBetter(wueWithdrawal, THRESHOLDS.wue.best, THRESHOLDS.wue.worst) : null
  };
  const index = scores.water != null
    ? Math.round(INDEX_WEIGHTS.energy * scores.energy +
        INDEX_WEIGHTS.carbon * scores.carbon + INDEX_WEIGHTS.water * scores.water)
    : null;

  const uncertaintyWatts = itSource === 'estimated' ? itWatts * ESTIMATION_UNCERTAINTY : 0;

  return {
    itWatts, facilityWatts, overheadWatts, itKWh, facilityKWh,
    pue, gridFactor, cueLocation, cueMarket, renewableShareProxy,
    cooling, coolingLabel: c.label, water,
    wueWithdrawal, wueConsumption, carbonKg,
    scores, index,
    uncertaintyWatts, itSource,
    energyPerJob: jobsPerInterval > 0 ? itKWh / jobsPerInterval : null,
    carbonPerJob: jobsPerInterval > 0 ? carbonKg / jobsPerInterval : null,
    jobsPerKWh: itKWh > 0 && jobsPerInterval > 0 ? jobsPerInterval / itKWh : null
  };
}

/**
 * Model validation: compare estimated vs measured readings, with a
 * comparable-boundary gate. Returns either a valid comparison with signed
 * bias %, relative error %, and MAE (over aligned history), or 'invalid'
 * with an explicit reason — never a misleading accuracy number.
 */
export function validateComparison({ estimated, measured, boundaryEstimated, boundaryMeasured,
  unit = 'W', intervalEstimated, intervalMeasured, history = [] }) {
  const reasons = [];
  if (!Number.isFinite(measured)) reasons.push('Measured reference is unavailable.');
  if (!Number.isFinite(estimated)) reasons.push('Estimate is unavailable.');
  if (boundaryEstimated && boundaryMeasured && boundaryEstimated !== boundaryMeasured) {
    reasons.push('Different measurement boundaries (' + boundaryEstimated + ' vs ' + boundaryMeasured + ').');
  }
  if (intervalEstimated != null && intervalMeasured != null &&
      Math.abs(intervalEstimated - intervalMeasured) > 1e-6) {
    reasons.push('Different measurement intervals.');
  }
  if (reasons.length) return { valid: false, reason: reasons.join(' '), biasPct: null, relativeErrorPct: null, mae: null };

  if (measured === 0) {
    return { valid: false, reason: 'N/A — measured reference is zero; relative error and bias are undefined.',
      biasPct: null, relativeErrorPct: null, mae: null,
      absoluteDifference: Math.abs(estimated) };
  }
  const diff = estimated - measured;
  const biasPct = (diff / measured) * 100;
  const relativeErrorPct = (Math.abs(diff) / measured) * 100;
  // MAE over aligned pairs only (same boundary, same interval, same units).
  const aligned = history.filter(h => h.unit === unit && h.boundaryEstimated === boundaryEstimated &&
    h.boundaryMeasured === boundaryMeasured && h.intervalEstimated === intervalEstimated &&
    h.intervalMeasured === intervalMeasured && Number.isFinite(h.measured) && Number.isFinite(h.estimated));
  const mae = aligned.length ? aligned.reduce((a, h) => a + Math.abs(h.estimated - h.measured), 0) / aligned.length
    : Math.abs(diff);
  return { valid: true, reason: null, biasPct, relativeErrorPct, mae, unit, n: aligned.length || 1 };
}
