# Stub Orbit API for the real-app Scheduled probe: a few GET routes, 404 {} for the rest. Logs every request.
import http.server, json, sys, datetime
now = datetime.datetime.now(datetime.timezone.utc)
nxt = (now + datetime.timedelta(hours=6)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
sched = {"id": "sch-nightly", "title": "Nightly ledger comparison", "intent": "Every day at 02:00 compare the ledger",
         "rule": {"kind": "daily", "time": "02:00"}, "timezone": "UTC", "workspaceId": "ws1", "workspaceName": "storefront-web",
         "envelope": {"workspaceId": "ws1", "accessLevel": "CHECK_ONLY", "runsPerWeek": 7}, "nextDueAt": nxt}
ROUTES = {
    "/api/schedules": {"schedules": [sched], "runs": [], "waitingTasks": []},
    "/api/schedules/drafts": {"drafts": []},
    "/api/agents": [{"id": "ws1", "name": "storefront-web", "runnerId": "r1"}],
    "/api/users/me": {"id": "u1", "email": "alex@example.com", "name": "Alex Morgan"},
}
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def _send(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
    def do_GET(self):
        path = self.path.split("?")[0]
        print("GET", self.path, flush=True)
        if path in ROUTES: self._send(200, ROUTES[path])
        else: self._send(404, {})
    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0); self.rfile.read(n)
        print("POST", self.path, flush=True); self._send(404, {})
    def log_message(self, *a): pass
http.server.ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
