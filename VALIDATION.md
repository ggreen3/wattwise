# Validation record — WattWise v2.1

**Status:** 10/10 specification (ChatGPT conditional sign-off, v2.1); implementation verified against automated independent equation checks and security checks. **Not ISO-certified**; a validated scientific instrument in the strict sense requires repeatable experiments with calibrated external power/water meters on real hardware (see limitations).

## Specification review history

| Round | Score | Key action |
|---|---|---|
| v2.0 initial spec review | 8/10 | Flagged Kenya grid factor (~12× too high), cooling-tower equation, agent CORS/auth, composite score |
| v2 revised spec | 9.2/10 | Corrected grid factor, water balance, ISO KPIs, component scores, security |
| v2.1 final amendments | 9.8/10 → 10/10 spec achievable | Full solids balance with drift, REF/CUE separation, ISO 2026 PUE + iPUE labeling, POST `/pair` pairing, Model Validation gates |

## Independent equation verification (`node --test tests/model.test.mjs`)

17/17 pass:
- EPRA unit conversion `0.055 tCO₂/MWh = 0.055 kgCO₂/kWh` and emissions arithmetic (`786,643.96 t / 14,384,041.20 MWh`)
- Nonlinear server power curve (idle 45 W → peak 320 W)
- DOE/EPA cooling-tower worked example (5800 kWh heat → E 8700 L, B 2900 L, M 11600 L)
- Drift = drift fraction × circulating **volume over interval** (not flow rate)
- Physically inconsistent drift > E/(C−1) flagged, not silently clamped
- CUE_location = PUE × grid EF; market-based CUE and renewable proxy independent
- WUE = site water / IT energy
- Component scores independent; teaching index N/A when water invalid
- Energy/job, CO₂/job, jobs/kWh from **completed** jobs
- Validation comparable-boundary gate, signed bias %, relative error %, MAE, zero-denominator N/A

## Agent security verification (12/12 pass)

Bad origin → 403; health → 200; telemetry without token → 401; wrong pairing code → 401; correct code → 200 + token; telemetry with token → 200; single-use code replay → 410; wrong origin with valid token → 403; revoke → 200; telemetry after revoke → 401; missing sensors → `it_watts: null` (no fabricated numbers).

## Browser verification

- All four instrument gauges render with sensible defaults (IT ~780 W, facility ~1014 W, carbon ~0.056 kg/h, water ~2.03 L/h).
- Geography experiment: Kenya EPRA 0.055 → South Africa 0.90 raised carbon 0.062 → 0.756 kg/h (~16×) with facility power unchanged; CUE = 1.30 × 0.90 = 1.1700 kgCO₂/kWh.
- Invalid water combination visibly flagged with reason; no silent clamping.
- No console errors (only benign PWA install / font notices).

## Limitations (explicitly disclosed in-app)

1. **Estimation is not measurement.** Browser JS cannot read hardware energy counters; ±25% is a declared modelling assumption, not a statistically validated confidence interval. Calibrate against a real meter before quantitative claims.
2. **RAPL/GPU/IPMI are telemetry-derived, not calibrated wall-power meters.** Sensor coverage is reported; partial sums are never claimed to be complete server consumption. Real hardware tests require a compatible Linux server (not available in this build environment).
3. **Water is modelled at the site boundary.** Heat rejected is estimated from facility electricity and cooling-path assumptions; circulation flow, cycles of concentration and drift fraction are user-supplied. No physical water meter integration. Upstream/source water, humidification, leaks and overflow excluded.
4. **Emission factors are location-based, generation-based, and often CO₂-only** (EPRA). T&D losses and CO₂e conversion are not applied; non-Kenya factors are illustrative references. Not a GHG Protocol-compliant Scope 2 inventory.
5. **PUE is a live interval estimate (iPUE-style), not an annual ISO/IEC 30134-2:2026 PUE.** REF is an electricity-only teaching proxy, not ISO-conformant REF. ISO/IEC 30134 does not prescribe universal good/bad thresholds or a composite score; teaching scores and the index are illustrative.
6. **Browser-local IndexedDB history is not an institutional monitoring database** and is not synchronized or tamper-proof.
7. **Chrome Local Network Access** may require an explicit user-gesture permission for an HTTPS PWA connecting to a localhost agent; the pairing flow is initiated by a click for this reason. Test on target Chrome/Edge versions in the workshop environment.

## Release gates still requiring real hardware

- Validate calculations against an independent calibrated wall power meter and water meter on actual lab hardware.
- Run repeated estimated-vs-measured sessions and publish the resulting bias/MAE.
- Confirm PWA installation and offline operation on target Chrome/Edge.
