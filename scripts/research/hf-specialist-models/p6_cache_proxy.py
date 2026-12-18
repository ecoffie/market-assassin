"""Local OpenAI-compatible caching proxy -> Ollama /api/chat for P6 (T1 + T5).

Sits between Mindy's unmodified scripts/gao-protest-eval/run-eval.mts and
scripts/gao-incumbent-eval/run-eval.mts (which speak OpenAI /v1/chat/completions)
and local Ollama (http://127.0.0.1:11434/api/chat), providing:
  1. Guaranteed Ollama options (num_ctx, temperature, num_predict, format).
  2. Atomic per-request disk checkpointing (resumes cleanly after any interruption).
  3. True live-call latency recording (elapsed_ms saved with each cached entry).
  4. --no-cache mode for non-scored smoke tests so smoke responses never leak into scored runs.

Usage:
  /tmp/hf-specialist-venv/bin/python scripts/research/hf-specialist-models/p6_cache_proxy.py \
      --port 18080 --cache-dir ~/.cache/mindy-hf-p6/proxy-cache
"""

import argparse
import hashlib
import json
import os
import re
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

OLLAMA_CHAT_URL = "http://127.0.0.1:11434/api/chat"


def slugify(s: str) -> str:
    return re.sub(r"[^a-zA-Z0-9._-]+", "_", s)


def atomic_write_json(path: Path, obj: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


def make_handler(cache_dir: Path, use_cache: bool, timeout_s: int):
    class ProxyHandler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            # Quiet standard access logs; we print structured progress lines instead
            pass

        def do_GET(self):
            if self.path.rstrip("/") == "/health":
                body = json.dumps({"ok": True, "use_cache": use_cache}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            self.send_response(404)
            self.end_headers()

        def do_POST(self):
            if not self.path.endswith("/chat/completions"):
                self.send_response(404)
                self.end_headers()
                return

            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            req = json.loads(raw.decode("utf-8"))

            model = req["model"]
            messages = req.get("messages", [])
            temperature = req.get("temperature", 0)
            max_tokens = req.get("max_tokens", 4096)
            response_format = req.get("response_format")
            ollama_options = dict(req.get("ollama_options") or {})
            merge_system = bool(req.get("merge_system_into_user", False))
            num_predict_cap = req.get("num_predict_cap")
            think_param = req.get("think")

            # Optional: merge system message into user prompt for models whose template rejects system role
            forwarded_messages = messages
            if merge_system and len(messages) >= 2 and messages[0].get("role") == "system":
                sys_txt = messages[0].get("content", "")
                rest = list(messages[1:])
                if rest and rest[0].get("role") == "user":
                    rest[0] = {
                        "role": "user",
                        "content": f"{sys_txt}\n\n{rest[0].get('content', '')}",
                    }
                    forwarded_messages = rest

            effective_predict = int(num_predict_cap) if num_predict_cap else int(max_tokens)
            options = {
                "temperature": temperature,
                "num_predict": effective_predict,
                **ollama_options,
            }

            ollama_payload = {
                "model": model,
                "messages": forwarded_messages,
                "stream": False,
                "options": options,
            }
            if response_format and response_format.get("type") == "json_object":
                ollama_payload["format"] = "json"
            if think_param is not None:
                ollama_payload["think"] = think_param

            cache_key = hashlib.sha256(
                json.dumps(
                    {
                        "model": model,
                        "messages": forwarded_messages,
                        "options": options,
                        "format": ollama_payload.get("format"),
                        "think": ollama_payload.get("think"),
                    },
                    sort_keys=True,
                ).encode("utf-8")
            ).hexdigest()

            cache_path = cache_dir / slugify(model) / f"{cache_key}.json"
            if use_cache and cache_path.exists():
                cached = json.loads(cache_path.read_text(encoding="utf-8"))
                out_bytes = json.dumps(cached["openai_response"]).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(out_bytes)))
                self.send_header("X-P6-Cache", "HIT")
                self.end_headers()
                self.wfile.write(out_bytes)
                return

            t0 = time.time()
            try:
                http_req = urllib.request.Request(
                    OLLAMA_CHAT_URL,
                    data=json.dumps(ollama_payload).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(http_req, timeout=timeout_s) as resp:
                    ollama_resp = json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                err_body = e.read().decode("utf-8", errors="replace")[:500]
                self.send_response(e.code)
                self.send_header("Content-Type", "text/plain")
                self.end_headers()
                self.wfile.write(err_body.encode("utf-8"))
                return
            except Exception as e:
                msg = repr(e).encode("utf-8")
                self.send_response(502)
                self.send_header("Content-Type", "text/plain")
                self.end_headers()
                self.wfile.write(msg)
                return

            elapsed_ms = round((time.time() - t0) * 1000.0, 1)
            msg_obj = ollama_resp.get("message") or {}
            content = msg_obj.get("content") or ""
            thinking = msg_obj.get("thinking") or ""
            prompt_tokens = int(ollama_resp.get("prompt_eval_count") or 0)
            completion_tokens = int(ollama_resp.get("eval_count") or 0)

            openai_resp = {
                "id": f"p6-{cache_key[:16]}",
                "object": "chat.completion",
                "created": int(time.time()),
                "model": model,
                "choices": [
                    {
                        "index": 0,
                        "message": {"role": "assistant", "content": content},
                        "finish_reason": ollama_resp.get("done_reason") or "stop",
                    }
                ],
                "usage": {
                    "prompt_tokens": prompt_tokens,
                    "completion_tokens": completion_tokens,
                    "total_tokens": prompt_tokens + completion_tokens,
                },
                "p6_meta": {
                    "live_elapsed_ms": elapsed_ms,
                    "prompt_eval_duration_ms": round((ollama_resp.get("prompt_eval_duration") or 0) / 1e6, 1),
                    "eval_duration_ms": round((ollama_resp.get("eval_duration") or 0) / 1e6, 1),
                    "thinking_chars": len(thinking),
                },
            }

            if use_cache:
                atomic_write_json(
                    cache_path,
                    {
                        "cache_key": cache_key,
                        "model": model,
                        "elapsed_ms": elapsed_ms,
                        "saved_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                        "openai_response": openai_resp,
                    },
                )

            out_bytes = json.dumps(openai_resp).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out_bytes)))
            self.send_header("X-P6-Cache", "MISS")
            self.end_headers()
            self.wfile.write(out_bytes)

    return ProxyHandler


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=18080)
    ap.add_argument("--cache-dir", default=os.path.expanduser("~/.cache/mindy-hf-p6/proxy-cache"))
    ap.add_argument("--no-cache", action="store_true")
    ap.add_argument("--timeout", type=int, default=300)
    args = ap.parse_args()

    cache_dir = Path(args.cache_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(cache_dir, not args.no_cache, args.timeout))
    print(f"[p6_cache_proxy] listening on http://{args.host}:{args.port} cache={not args.no_cache} dir={cache_dir}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
