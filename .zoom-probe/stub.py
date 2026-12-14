#!/usr/bin/env python3
# TEMPORARY evidence probe (never merged): the slice of the Orbit API the Mac app's conversation page reads, for one
# conversation (S1) whose agent created three tasks, and those tasks' detail. Every request is logged; anything not
# served is a 404. All data is made up. Adapted from docs/evidence/session-created-tasks-probe/stub.py.
import json, sys, time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
LOG = sys.argv[2] if len(sys.argv) > 2 else "requests.log"

def ago(minutes):
    return (datetime.now(timezone.utc) - timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%S.000Z")

DAY = 24 * 60
USER = {"id": "u1", "email": "owner@example.com", "name": "Owner", "role": "MEMBER",
        "createdAt": ago(90 * DAY), "preferences": {"theme": "system"}}
RUNNER = {"id": "r1", "name": "dev-box", "displayName": "dev-box", "online": True, "status": "ONLINE",
          "version": "0.1.120", "maxConcurrent": 4, "lastHeartbeatAt": ago(0), "capabilities": [],
          "engines": [{"engine": "claude", "installed": True, "version": "2.1.290", "auth": "yes"}]}
AGENT = {"id": "a1", "name": "orbit", "provider": "claude", "lastProvider": "claude", "runnerId": "r1",
         "enabled": True, "enableWorktree": True, "effort": "", "workDir": "/srv/orbit",
         "appendSystemPrompt": "", "workDirExists": True, "workDirIsGit": True}

S1 = {"id": "S1", "publicId": "S1", "title": "Find in session for guests", "status": "SUCCEEDED",
      "runStatus": "SUCCEEDED", "runState": "SUCCEEDED", "sessionState": "SUCCEEDED", "lifecycleState": "OPEN",
      "agentId": "a1", "assignedRunnerId": "r1", "provider": "claude", "taskId": None, "projectId": None,
      "projectTitle": None, "listedAt": ago(28), "createdAt": ago(60), "updatedAt": ago(28), "lastTurnAt": ago(28),
      "lastUserText": "File the guest find-in-session work as a task.",
      "lastAssistantText": "Filed it: Find in session for guests (web + iOS).",
      "createdTasksActive": {"running": 1, "queued": 0, "done": 1, "failed": 0, "total": 3}}

TITLES = ["macOS 文字缩放快捷键失效 — layout follows the text size",
          "Composer 收起时偶发显示异常 on narrow windows",
          "手机会话内搜索功能 Find in session for guests",
          "Scheduled 页面交互对齐 with the web timeline",
          "优化 iOS 卡片过长问题 and the Mac card spacing"]
EXTRA = []
for i, t in enumerate(TITLES):
    s = dict(S1); s.update({"id": "S%d" % (i + 2), "publicId": "S%d" % (i + 2), "title": t,
                            "listedAt": ago(40 + 7 * i), "updatedAt": ago(40 + 7 * i), "lastTurnAt": ago(40 + 7 * i),
                            "lastAssistantText": "Rebased onto latest main, rebuilt and verified on the Mac mini.",
                            "createdTasksActive": None})
    EXTRA.append(s)

TASKS = {
    "T1": ("Find in session for guests (web + iOS)", "OPEN", False, 30),
    "T2": ("Guest search: keyboard shortcut on the Mac", "IN_PROGRESS", True, 26),
    "T3": ("Document find in session in the help center", "DONE", False, 40),
}

def created():
    items = [{"id": t, "title": v[0], "status": v[1], "running": v[2], "queued": False, "createdAt": ago(v[3]),
              "projectId": None, "replaces": None} for t, v in TASKS.items()]
    return {"total": 3, "running": 1, "failed": 0, "done": 1, "items": items, "projects": []}

def task(tid):
    title, status, running, minutes = TASKS[tid]
    return {"id": tid, "publicId": tid, "title": title, "status": status,
            "description": "Guests on a shared conversation can search it with Find, as the owner can: the web's "
                           "find bar and the iOS search field, both limited to what the guest may read.",
            "createdAt": ago(minutes), "updatedAt": ago(minutes), "creatorSessionId": "S1", "creatorType": "AGENT",
            "running": running, "queued": False, "autoRunWhenReady": True, "dependencyState": "READY",
            "runnable": True, "labels": [], "comments": [], "sessions": [], "dependsOn": [], "dependedOnBy": [],
            "creatorSession": {"id": "S1", "title": S1["title"]}, "_count": {"comments": 0}}

EMPTY = ["providers", "providers/mine", "providers/pools", "providers/shared-pools", "session-tags",
         "session-folders", "task-lists", "watches", "tasks/active", "tasks/counts", "notifications"]

class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        with open(LOG, "a") as f:
            f.write("%s %s\n" % (datetime.now().strftime("%H:%M:%S"), fmt % args))

    def send(self, status, body=None):
        data = b"" if body is None else json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parts = [p for p in urlparse(self.path).path.split("/") if p]
        if parts == ["api", "events"]:
            return self.stream()
        if parts == ["api", "users", "me"]:
            return self.send(200, USER)
        if parts == ["api", "agents"]:
            return self.send(200, [AGENT])
        if parts == ["api", "agents", "a1"]:
            return self.send(200, AGENT)
        if parts == ["api", "runners"]:
            return self.send(200, [RUNNER])
        if parts == ["api", "runners", "r1"]:
            return self.send(200, RUNNER)
        if parts[:2] == ["api", "sessions"]:
            rest = parts[2:]
            if rest == []:
                return self.send(200, [S1] + EXTRA)
            if rest[0] == "S1":
                more = rest[1:]
                if more == []:
                    return self.send(200, S1)
                if more[0] == "events":
                    return self.send(200, {"items": [], "nextCursor": None, "events": []})
                if more[0] == "created-tasks":
                    return self.send(200, created())
                if more[0] == "owner-items":
                    return self.send(200, {"needsYou": [], "withCoordinator": []})
                if more[0] in ("retry-message", "capabilities", "owner-confirmation", "watches", "attribution"):
                    return self.send(200, {})
        if parts[:2] == ["api", "tasks"] and len(parts) >= 3 and parts[2] in TASKS:
            if len(parts) == 3 or parts[3:] == ["row"]:
                return self.send(200, task(parts[2]))
        if parts == ["api", "wiki", "spaces"] or parts == ["api", "projects"] or parts == ["api", "projects", "sidebar"]:
            return self.send(200, [])
        if parts[:1] == ["api"] and len(parts) >= 2 and "/".join(parts[1:]) in EMPTY:
            return self.send(200, [])
        if parts == ["api", "tasks"]:
            return self.send(200, [task(t) for t in TASKS])
        if parts == ["api", "tasks", "page"]:
            return self.send(200, {"items": [task(t) for t in TASKS], "nextCursor": None})
        with open(LOG, "a") as f:
            f.write("NOT SERVED %s\n" % self.path)
        return self.send(404, {"statusCode": 404, "message": "not in the probe"})

    def stream(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        try:
            while True:
                self.wfile.write(b": ping\n\n")
                self.wfile.flush()
                time.sleep(10)
        except (BrokenPipeError, ConnectionResetError):
            return

    def do_POST(self):
        return self.send(409, {"statusCode": 409, "message": "the probe does not write"})
    do_PATCH = do_POST
    do_DELETE = do_POST

class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    def server_bind(self):  # no reverse lookup: on macOS it raises a local-network prompt over the app
        import socketserver
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = "localhost", self.server_address[1]

if __name__ == "__main__":
    Server(("127.0.0.1", PORT), Handler).serve_forever()
