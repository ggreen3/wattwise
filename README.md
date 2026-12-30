# WattWise v2.1

**An experimental data-lab environmental measurement & validation platform.**

Not just another energy calculator: WattWise makes the distinction between **what computers consume**, **what software estimates**, **what sensors actually report**, and **what environmental accounting can legitimately conclude** a first-class teaching feature. Installable PWA, zero build step, zero frontend dependencies, deploys free on GitHub + Vercel.

> Illustrative teaching instrument aligned to ISO/IEC 30134 — **not ISO-certified**, not an institutional monitoring database.

## What makes it distinct

Existing tools solve adjacent problems: PowerTOP (power diagnostics), Scaphandre (RAPL exporters), Kepler (container/node energy), Cloud Carbon Footprint (cloud estimates). WattWise's niche is **classroom-grade experimental validation**:

- **Any device**: estimation mode runs in any modern browser (a browser cannot read hardware energy counters).
- **Upgrade to real telemetry**: optional authenticated Python agent on a Linux server (RAPL / nvidia-smi / IPMI / Redfish).
- **Model Validation is the centrepiece**: estimated vs telemetry-derived readings with signed bias, relative error and MAE — gated by a comparable-boundary check that shows *"Comparison invalid"* instead of a misleading accuracy figure.
- **Rigorous provenance**: every value classified (measured / telemetry-derived / estimated / modelled / user-entered) with formula, sensor coverage, cited dated emission factor and scope boundaries exportable to CSV.

## Quick start

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

Deploy: push to GitHub → Vercel → **Add New Project** → import repo → Framework preset **Other** (no build command, output `.`). `vercel.json` sets SW cache headers.

## Scientific basis

| KPI | Formula | Reference |
|---|---|---|
| PUE (live interval / iPUE-style) | `E_facility / E_IT` | ISO/IEC 30134-2:2026 (published 16 Jan 2026; standard PUE is 12-month) |
| CUE (location-based) | `PUE × EF_grid` | ISO/IEC 30134-8:2022 |
| CUE (market-based) | `PUE × EF_contractual` (separate input) | ISO/IEC 30134-8:2022 |
| REF (teaching proxy) | electricity-only renewable share | ISO/IEC 30134-3:2016 (+ Amd 2018); broader boundary not implemented |
| WUE | site water (L) / `E_IT` (kWh) | ISO/IEC 30134-9:2022 |
| IT power (estimate) | `45 + (320 − 45) × load^1.15` W/server, declared ±25% | modelling assumption, not validated CI |
| Cooling-tower water | `E = Q_rejected(kWh) × 3600 / 2400` L; `D = f_d × flow × t`; `B + D = E/(C−1)`; `M = E + B + D` | US DOE / EPA WaterSense |

**Emission factors**: Kenya default **0.055 kgCO₂/kWh** (EPRA *Energy & Petroleum Statistics Report FY ended 30 June 2025*, p.32; CO₂-only, location-based, generation-based); alternative **0.05792 kgCO₂/kWh** (EPRA *Biannual Report Jul–Dec 2025*, p.25). T&D losses and CO₂e conversion are not applied; other regions are illustrative references with source/year shown. Custom factors supported.

**Water model**: full dissolved-solids balance `B + D = E/(C−1)` (drift has circulating-water solids concentration; leaks/overflow excluded; 2400 kJ/kg approximate; heat rejected ≠ cooling electrical input). Reports make-up (site withdrawal), consumption/loss (E+D), and blowdown (discharge) separately. If `D > E/(C−1)`, the input combination is flagged **physically invalid** rather than silently clamped. Air-cooled = 0 modelled cooling water; upstream power-generation water and humidification excluded.

**Scope & boundary**: included = IT electricity, cooling/facility electricity via PUE, modelled site cooling-tower water, location-based grid CO₂. Excluded = embodied hardware, refrigerant leakage, disposal, off-site/source power-generation water, humidification, leaks.

## Verification & evidence

- `node --test tests/model.test.mjs` — **17/17 independent equation checks pass** (EPRA unit arithmetic, nonlinear power curve, DOE/EPA cooling worked example, drift volume scaling, physically-invalid drift rejection, CUE = PUE × EF, market-based CUE independence, WUE, component scores, energy/carbon per completed job, validation bias/MAE/zero-denominator gates).
- Agent security suite — **12/12 checks pass** (Origin allowlist, strict Host, bearer auth, single-use code, replay rejection, wrong-origin rejection, revocation, graceful missing-sensor fallback).
- Browser smoke tests: render, tab navigation, geography experiment (0.062 → 0.756 kg/h on Kenya→South Africa, CUE = 1.1700 exactly), invalid-water flagging.
- See [`VALIDATION.md`](VALIDATION.md) for the full evidence record, limitations and verification status.

## Local agent

See [`agent/README.md`](agent/README.md) for the authenticated pairing flow (`POST /pair` one-time code → bearer token), RAPL wraparound/coverage rules, and remote TLS requirements.

## 60-minute workshop sequence

1. Intro: environmental costs of computing (5 min)
2. Estimation mode & declared uncertainty (10 min)
3. **Experiment 01** — Workload: does 2× load = 2× power? (10 min)
4. **Experiment 02** — Geography: same load, different grid (10 min)
5. **Experiment 03** — Cooling: can better PUE worsen WUE? (10 min)
6. **Experiment 04** — Estimated vs measured with Model Validation (10 min)
7. Discussion: scope, limitations, and *"can a system become more energy-efficient while becoming less environmentally sustainable?"* (5 min)

## Files

```
index.html              Tesla-style instrument cluster UI
styles.css              dark control-dashboard theme
app.js                  UI wiring, charts, IndexedDB, pairing, validation, exports
model.js                pure scientific model (no DOM; unit-tested)
sw.js / manifest...     installable offline PWA
agent/agent.py          authenticated zero-dependency Linux telemetry agent
tests/model.test.mjs    17 independent equation checks
VALIDATION.md           evidence record, limitations, release-gate status
CHANGELOG.md            version history
vercel.json             static deploy config
```
