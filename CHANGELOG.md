# Changelog

## 2.1.0
- Corrected Kenya grid factor to EPRA FY2024/25 0.055 kgCO₂/kWh (CO₂-only, location-based, generation-based) + EPRA Jul–Dec 2025 0.05792 option; added source, reference year and basis display.
- Replaced cooling-tower water equation with full DOE/EPA solids balance: `E = Q·3600/2400`, `D = f_d·flow·t`, `B + D = E/(C−1)`, `M = E+B+D`; exposes make-up (withdrawal), consumption/loss and blowdown (discharge); flags physically inconsistent drift instead of clamping.
- Added ISO/IEC 30134 register (30134-2:2026, -3:2016+Amd2018, -8:2022, -9:2022), live interval PUE (iPUE-style) labeling, separate location-based CUE, market-based CUE, and electricity-only renewable share proxy.
- Replaced single composite with three independent teaching assessment scores against fixed documented thresholds + configurable-weight illustrative index; raw KPI always displayed.
- Added Model Validation with comparable-boundary gate, signed bias %, relative error %, MAE and zero-denominator handling; energy/job and CO₂/job from completed jobs.
- Added Scope & Boundary disclosure panel, provenance ledger, provenance-rich CSV export, experiment report export, and IndexedDB browser-local history.
- Hardened local agent: POST `/pair` one-time code → random session bearer token, strict Origin/Host validation, rate limiting, hashed session storage (0600), revocation, mandatory TLS for remote binding, RAPL `max_energy_range_uj` wraparound, nested-domain exclusion and per-sensor coverage reporting.
- Tesla-inspired dark instrument-cluster UI; 17 automated equation tests.

## 1.0.0
- Initial PWA with estimation mode, three headline metrics, live chart, CSV export, and optional unauthenticated local agent (superseded).
