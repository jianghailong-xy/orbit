# TEMPORARY evidence probe: DeepSeek's POST /chat/completions as the apiserver reaches it (DEEPSEEK_BASE_URL). Every
# request is logged (what the guest route sent), and each is answered with one optimized prompt.
import json, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOG = sys.argv[2]
ANSWER = {
    "segments": [
        {"text": "Please also fix the PDF export the same way: ", "added": False},
        {"text": "make its test wait for the report's last batch to be written, ", "added": True},
        {"text": "then run both export suites five times and tell me how many runs pass.", "added": False},
    ],
    "language": "en",
}

class H(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length") or 0))
        with open(LOG, "a") as f:
            f.write(time.strftime("%H:%M:%S ") + self.path + " " + body.decode("utf-8", "replace") + "\n")
        out = json.dumps({"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(ANSWER)}}],
                          "usage": {"prompt_tokens": 400, "completion_tokens": 60}}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def log_message(self, *a):
        pass

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
