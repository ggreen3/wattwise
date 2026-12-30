#!/usr/bin/env python3
"""WattWise local telemetry agent v2.1 — authenticated, zero-dependency.

Pairing flow (Chrome Local Network Access compatible):
  1. `python3 agent.py` prints a one-time, short-lived 6-digit pairing code.
  2. User clicks "Connect local agent" in WattWise (user gesture), then enters
     the code. Frontend POSTs {"code": "......"} with its Origin to /pair.
  3. Agent validates Origin + code (single-use, attempt-limited), mints a
     random session bearer token bound to that Origin, returns it once.
  4. Frontend calls GET /telemetry with Authorization: Bearer <token>.
  5. POST /revoke ends the session. No persistent token is placed in the
     static frontend bundle; only token hashes are stored on disk (0600).

Endpoints: GET /health, GET /telemetry (read-only), GET /status,
           POST /pair, POST /revoke (narrowly scoped exceptions).
"""
import argparse
import glob
import hashlib
import hmac
import json
import os
import secrets
import ssl
import stat
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

AGENT_VERSION = '2.1.0'
STATE_FILE = os.path.expanduser('~/.wattwise-agent-sessions.json')
RAPL_FILES = []
_last_rapl = {}
READINGS = {'it_watts': None, 'updated': 0, 'sensors': []}

PAIR_CODE = None
PAIR_EXPIRES = 0
PAIR_ATTEMPTS = 0
PAIR_LOCKED_UNTIL = 0
SESSIONS = {}          # token_hash -> {origin, created, last_seen}
ALLOWED_ORIGINS = set()
RATE = {}              # key -> [timestamp,...]
RATE_LOCK = threading.Lock()
RATE_MAX = 60          # requests per window per token
RATE_WINDOW = 60


def log(msg):
    print(msg, flush=True)


def sha256(s):
    return hashlib.sha256(s.encode()).hexdigest()


def load_sessions():
    global SESSIONS
    try:
        with open(STATE_FILE) as f:
            SESSIONS = json.load(f)
    except (OSError, ValueError):
        SESSIONS = {}


def save_sessions():
    d = os.path.dirname(STATE_FILE)
    os.makedirs(d, exist_ok=True)
    tmp = STATE_FILE + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(SESSIONS, f)
    os.chmod(tmp, stat.S_IRUSR | stat.S_IWUSR)
    os.replace(tmp, STATE_FILE)
    os.chmod(STATE_FILE, stat.S_IRUSR | stat.S_IWUSR)


def rate_ok(key):
    now = time.time()
    with RATE_LOCK:
        q = [t for t in RATE.get(key, []) if now - t < RATE_WINDOW]
        if len(q) >= RATE_MAX:
            RATE[key] = q
            return False
        q.append(now)
        RATE[key] = q
        return True


def init_rapl():
    global RAPL_FILES
    cands = sorted(glob.glob('/sys/class/powercap/intel-rapl*/energy_uj'))
    RAPL_FILES = [f for f in cands if os.path.isfile(f) and os.access(f, os.R_OK)]
    return len(RAPL_FILES)


def read_rapl():
    """Return (watts, domains, sensor_records) from top-level RAPL domains.
    P = dE(J)/dt(s); wraparound handled via max_energy_range_uj; implausible
    negative or large deltas rejected. Nested child domains are skipped to
    avoid double counting."""
    now = time.monotonic()
    total_uj = 0.0
    used = []
    errors = []
    for f in RAPL_FILES:
        base = os.path.dirname(f)
        if glob.glob(os.path.join(base, 'intel-rapl:*', 'energy_uj')):
            continue
        try:
            with open(f) as fh:
                uj = float(fh.read().strip())
            max_range = None
            mr_path = os.path.join(base, 'max_energy_range_uj')
            if os.path.isfile(mr_path):
                with open(mr_path) as fh:
                    max_range = float(fh.read().strip())
            prev = _last_rapl.get(f)
            _last_rapl[f] = (now, uj)
            if prev is None:
                continue
            dt = now - prev[0]
            duj = uj - prev[1]
            if dt <= 0:
                continue
            if duj < 0:
                if max_range:
                    duj += max_range
                else:
                    errors.append('counter reset or wrap without max_energy_range_uj: ' + base)
                    continue
            # Reject implausibly large delta (> 2 kW per domain over the interval)
            if duj / dt > 2e9:
                errors.append('implausible delta rejected: ' + base)
                continue
            total_uj += duj / dt
            used.append(os.path.basename(base))
        except (OSError, ValueError) as e:
            errors.append('read error: ' + str(e))
    recs = []
    if used:
        recs.append({'sensor': 'intel_rapl', 'coverage': 'cpu_package/DRAM (telemetry-derived, not calibrated wall power)',
                     'domains': used, 'watts': round(total_uj / 1e6, 1),
                     'status': 'measured_telemetry', 'errors': errors})
        return round(total_uj / 1e6, 1), recs
    return None, recs


def read_gpu():
    try:
        out = subprocess.check_output(
            ['nvidia-smi', '--query-gpu=power.draw', '--format=csv,noheader,nounits'],
            stderr=subprocess.DEVNULL, timeout=2, text=True)
        vals = [float(x.strip()) for x in out.strip().splitlines() if x.strip()]
        if vals:
            return round(sum(vals), 1), {'sensor': 'nvidia-smi', 'coverage': 'gpu_board (telemetry-derived)',
                'watts': round(sum(vals), 1), 'status': 'measured_telemetry', 'errors': []}
    except Exception:
        pass
    return None, None


def read_chassis():
    try:
        out = subprocess.check_output(['ipmitool', 'sensor', 'list'],
                                      stderr=subprocess.DEVNULL, timeout=2, text=True)
        for line in out.splitlines():
            if 'watts' in line.lower():
                for p in [x.strip() for x in line.split('|')]:
                    if p.lower().endswith('watts'):
                        val = float(p.split()[0])
                        return val, {'sensor': 'ipmitool', 'coverage': 'chassis (wall-level estimate)',
                                     'watts': val, 'status': 'measured_telemetry', 'errors': []}
    except Exception:
        pass
    url = os.environ.get('WATTWISE_REDFISH_URL')
    if url:
        try:
            import urllib.request
            req = urllib.request.Request(url.rstrip('/') +
                '/redfish/v1/Chassis/System.Embedded.1/Power/PowerControl')
            tok = os.environ.get('WATTWISE_REDFISH_TOKEN')
            if tok:
                req.add_header('X-Auth-Token', tok)
            ctx = ssl.create_default_context()
            with urllib.request.urlopen(req, timeout=2, context=ctx) as r:
                d = json.load(r)
            p = d.get('PowerConsumedWatts')
            if p is not None:
                val = float(p)
                return val, {'sensor': 'redfish', 'coverage': 'chassis (wall-level estimate)',
                             'watts': val, 'status': 'measured_telemetry', 'errors': []}
        except Exception:
            pass
    return None, None


def sample():
    chassis, c_rec = read_chassis()
    rapl, r_recs = read_rapl()
    gpu, g_rec = read_gpu()
    sensors = [x for x in ([c_rec] + r_recs + [g_rec]) if x]
    if chassis is not None:
        total = chassis
        coverage = 'chassis'
    else:
        parts = [r for r in [rapl, gpu] if r is not None]
        total = round(sum(parts), 1) if parts else None
        coverage = '+'.join([('cpu_package' if rapl is not None else '') , ('gpu' if gpu is not None else '')]).strip('+')
    READINGS['it_watts'] = total
    READINGS['coverage'] = coverage or 'none'
    READINGS['sensors'] = sensors
    READINGS['updated'] = time.time()


def loop():
    init_rapl()
    while True:
        sample()
        time.sleep(1)


def new_pair_code():
    global PAIR_CODE, PAIR_EXPIRES, PAIR_ATTEMPTS
    PAIR_CODE = ''.join(str(secrets.randbelow(10)) for _ in range(6))
    PAIR_EXPIRES = time.time() + 120
    PAIR_ATTEMPTS = 0
    return PAIR_CODE


class Handler(BaseHTTPRequestHandler):
    server_version = 'WattWiseAgent/' + AGENT_VERSION

    def _origin(self):
        return self.headers.get('Origin', '')

    def _origin_ok(self, origin):
        if not origin:
            return False
        try:
            p = urlparse(origin)
            if p.scheme not in ('http', 'https'):
                return False
            return origin in ALLOWED_ORIGINS
        except ValueError:
            return False

    def _host_ok(self):
        host = self.headers.get('Host', '')
        allowed = {'127.0.0.1:%d' % self.server.server_port, 'localhost:%d' % self.server.server_port}
        if self.server.remote_mode:
            allowed.add(self.server.bind_host + ':' + str(self.server.server_port))
        return host in allowed

    def _cors_headers(self, origin):
        if origin in ALLOWED_ORIGINS:
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
            self.send_header('Access-Control-Max-Age', '600')

    def _send(self, code, obj, origin=''):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self._cors_headers(origin)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _guard(self):
        origin = self._origin()
        if not self._host_ok():
            self._send(403, {'error': 'invalid Host header'}, origin)
            return None
        if not self._origin_ok(origin):
            self._send(403, {'error': 'origin not allowed'}, origin)
            return None
        if not rate_ok(origin + ':' + self.path):
            self._send(429, {'error': 'rate limit exceeded'}, origin)
            return None
        return origin

    def do_OPTIONS(self):
        origin = self._origin()
        if self._host_ok() and self._origin_ok(origin):
            self.send_response(204)
            self._cors_headers(origin)
            self.end_headers()
        else:
            self.send_response(403); self.end_headers()

    def do_POST(self):
        global PAIR_ATTEMPTS, PAIR_LOCKED_UNTIL, PAIR_CODE, PAIR_EXPIRES
        origin = self._guard()
        if origin is None:
            return
        length = int(self.headers.get('Content-Length', '0') or 0)
        if length > 1024:
            self._send(413, {'error': 'body too large'}, origin); return
        try:
            data = json.loads(self.rfile.read(length) or b'{}')
        except ValueError:
            self._send(400, {'error': 'invalid JSON'}, origin); return

        if self.path == '/pair':
            if time.time() < PAIR_LOCKED_UNTIL:
                self._send(429, {'error': 'pairing temporarily locked'}, origin); return
            if not PAIR_CODE or time.time() > PAIR_EXPIRES:
                self._send(410, {'error': 'pairing code expired; restart agent'}, origin); return
            PAIR_ATTEMPTS += 1
            if PAIR_ATTEMPTS > 5:
                PAIR_LOCKED_UNTIL = time.time() + 300
                self._send(429, {'error': 'too many attempts; locked for 5 minutes'}, origin); return
            code = str(data.get('code', ''))
            if not hmac.compare_digest(code, PAIR_CODE):
                self._send(401, {'error': 'invalid pairing code'}, origin); return
            # Single-use code
            PAIR_CODE = None
            token = secrets.token_urlsafe(32)
            SESSIONS[sha256(token)] = {'origin': origin, 'created': time.time(), 'last_seen': time.time()}
            save_sessions()
            log('Paired session established for ' + origin)
            self._send(200, {'token': token, 'agent': AGENT_VERSION, 'origin': origin}, origin)
            return

        if self.path == '/revoke':
            tok = self.headers.get('Authorization', '')
            if tok.startswith('Bearer '):
                h = sha256(tok[7:])
                if h in SESSIONS and SESSIONS[h]['origin'] == origin:
                    del SESSIONS[h]
                    save_sessions()
                    self._send(200, {'revoked': True}, origin)
                    return
            self._send(401, {'error': 'unauthorized'}, origin)
            return

        self._send(404, {'error': 'not found'}, origin)

    def do_GET(self):
        origin = self._guard()
        if origin is None:
            return
        if self.path == '/health':
            self._send(200, {'status': 'ok', 'agent': AGENT_VERSION, 'remote_mode': self.server.remote_mode}, origin)
            return
        auth = self.headers.get('Authorization', '')
        h = sha256(auth[7:]) if auth.startswith('Bearer ') else ''
        sess = SESSIONS.get(h)
        if not sess or not hmac.compare_digest(sess.get('origin', ''), origin):
            self._send(401, {'error': 'unauthorized'}, origin); return
        sess['last_seen'] = time.time()
        if self.path == '/status':
            self._send(200, {'status': 'ok', 'origin': sess['origin'],
                             'coverage': READINGS.get('coverage'), 'updated': READINGS['updated']}, origin)
            return
        if self.path == '/telemetry':
            self._send(200, {
                'agent': AGENT_VERSION,
                'it_watts': READINGS['it_watts'],
                'coverage': READINGS.get('coverage'),
                'measurement_type': 'telemetry-derived (not calibrated wall power)',
                'sensors': READINGS['sensors'],
                'updated': READINGS['updated']
            }, origin)
            return
        self._send(404, {'error': 'not found'}, origin)

    def log_message(self, *args):
        pass  # never log pairing codes or bearer tokens


def main():
    global ALLOWED_ORIGINS
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=8765)
    ap.add_argument('--host', default='127.0.0.1')
    ap.add_argument('--allow-remote', action='store_true')
    ap.add_argument('--tls-cert')
    ap.add_argument('--tls-key')
    ap.add_argument('--allowed-origins', default='http://localhost:8000,http://127.0.0.1:8000,http://localhost:8765,http://127.0.0.1:8765')
    args = ap.parse_args()

    if args.allow_remote:
        if not (args.tls_cert and args.tls_key):
            ap.error('--allow-remote requires --tls-cert and --tls-key (TLS is mandatory for remote binding).')
        log('WARNING: remote binding enabled; TLS + bearer auth required.')
    ALLOWED_ORIGINS = {o.strip().rstrip('/') for o in args.allowed_origins.split(',') if o.strip()}

    load_sessions()
    threading.Thread(target=loop, daemon=True).start()
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    srv.remote_mode = args.allow_remote
    srv.bind_host = args.host
    if args.tls_cert and args.tls_key:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(args.tls_cert, args.tls_key)
        srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    scheme = 'https' if (args.tls_cert and args.tls_key) else 'http'
    log('WattWise agent %s listening on %s://%s:%d' % (AGENT_VERSION, scheme, args.host, args.port))
    log('Allowed origins: ' + ', '.join(sorted(ALLOWED_ORIGINS)))
    log('One-time pairing code (valid 120 s): ' + new_pair_code())
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        log('Agent stopped.')


if __name__ == '__main__':
    main()
