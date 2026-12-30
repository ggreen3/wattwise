# WattWise local telemetry agent (v2.1)

Zero-dependency Python 3 agent for Linux servers. Exposes **telemetry-derived** hardware readings over an authenticated localhost session so the WattWise PWA can run Model Validation. Browsers cannot read hardware energy counters directly — this agent is the opt-in upgrade from estimation mode.

## Run

```bash
python3 agent/agent.py
```

The terminal prints a **one-time 6-digit pairing code (valid 120 s)**. In WattWise: *Validation → Connect local agent → enter code → Pair*.

## Endpoints & security model

| Endpoint | Method | Auth | Purpose |
|---|---|---|---|
| `/health` | GET | Origin allowlist | Availability check |
| `/pair` | POST | One-time code + Origin | Exchange code for random session bearer token (single-use, 5-attempt lockout) |
| `/telemetry` | GET | Bearer token + Origin | Read hardware readings |
| `/status` | GET | Bearer token + Origin | Session status |
| `/revoke` | POST | Bearer token + Origin | End session |

- Binds `127.0.0.1` by default; strict `Host` validation (DNS-rebinding defence).
- Explicit Origin allowlist (never `*`); `Authorization` header validated independently of CORS; only token hashes stored on disk in a `0600` file (`~/.wattwise-agent-sessions.json`); constant-time comparisons; rate limiting; no credentials or codes logged.
- Telemetry API is read-only; `/pair` and `/revoke` are narrowly scoped POST exceptions. Pairing code is never sent in a URL query string.
- Remote binding requires `--allow-remote` **plus** `--tls-cert` and `--tls-key`; a bare flag is refused.

```bash
python3 agent/agent.py \
  --allowed-origins "https://your-project.vercel.app,http://localhost:8000" \
  --tls-cert cert.pem --tls-key key.pem --allow-remote
```

## Sensors (best available, with coverage reporting)

| Source | Requirement | Coverage reported |
|---|---|---|
| IPMI / Redfish chassis power | `ipmitool`, or `WATTWISE_REDFISH_URL` (+ `WATTWISE_REDFISH_TOKEN`, TLS verified) | `chassis` |
| Intel/AMD RAPL | readable `/sys/class/powercap/intel-rapl*/energy_uj` | `cpu_package/DRAM (telemetry-derived)` |
| NVIDIA GPU | `nvidia-smi` | `gpu_board` |

RAPL power is computed as `P = ΔE(J)/Δt(s)` with wraparound via `max_energy_range_uj`, counter-reset and implausible-delta rejection, and nested parent/child domain exclusion to avoid double counting. **RAPL/GPU/IPMI are telemetry-derived, not calibrated external wall-power meters**, and a partial sensor sum is never claimed to be complete server consumption. Use a dedicated read-only Redfish account; never expose the Redfish token to frontend JS.
