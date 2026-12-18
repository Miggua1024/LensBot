from __future__ import annotations

import json
import logging
import mimetypes
import os
import threading
import time
import uuid
from dataclasses import dataclass, field
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from shutil import copyfileobj
from typing import Any
from urllib.parse import parse_qs, urlparse

PROJECT_ROOT = Path(__file__).resolve().parents[2]
os.environ.setdefault("MPLBACKEND", "Agg")
os.environ.setdefault("MPLCONFIGDIR", str(PROJECT_ROOT / ".cache" / "matplotlib"))
logging.getLogger("matplotlib").setLevel(logging.ERROR)
logging.getLogger("matplotlib.font_manager").setLevel(logging.ERROR)

from agent.llm import LLM_PROVIDERS, get_runtime_llm_config
from agent.settings import AgentResult
from agent.workflow import LensResearchAgent
from runtime.artifacts import build_preview_payload as build_runtime_preview_payload
from runtime.timeline import TimelineCatalog
from subagents.types import (
    DEFAULT_OPTIMIZATION_MAX_TURNS,
    LensDesignParams,
    build_agent_input,
    load_default_params,
    public_params_dict,
)


WORKSPACE_ROOT = PROJECT_ROOT.parent.parent.parent
UI_ROOT = PROJECT_ROOT / "src" / "ui"
UI_TEMPLATE_PATH = UI_ROOT / "dashboard.html"
STATIC_ROOTS = {
    "/ui/": UI_ROOT,
    "/assets/": UI_ROOT / "assets",
    "/results/": PROJECT_ROOT / "results",
}
HOST = "127.0.0.1"
PORT = 8000
CLIENT_DISCONNECT_ERRORS = (BrokenPipeError, ConnectionResetError, ConnectionAbortedError)


def _cli_task_line(message: str) -> None:
    print(f"[LensBot] {message}", flush=True)


@dataclass
class RunState:
    run_id: str
    events: list[dict[str, Any]] = field(default_factory=list)
    next_event_id: int = 0
    done: bool = False
    condition: threading.Condition = field(default_factory=threading.Condition)

    def publish(self, event: dict[str, Any]) -> None:
        with self.condition:
            event_with_id = dict(event)
            event_with_id["id"] = self.next_event_id
            self.next_event_id += 1
            self.events.append(event_with_id)
            self.condition.notify_all()

    def close(self) -> None:
        with self.condition:
            self.done = True
            self.condition.notify_all()


RUNS: dict[str, RunState] = {}
RUNS_LOCK = threading.Lock()


def build_agent() -> LensResearchAgent:
    return LensResearchAgent(load_default_params(PROJECT_ROOT), PROJECT_ROOT)


def build_defaults_payload() -> dict[str, Any]:
    params = load_default_params(PROJECT_ROOT)
    llm = get_runtime_llm_config()
    return {
        "params": public_params_dict(params),
        "optimization": {"max_turns": DEFAULT_OPTIMIZATION_MAX_TURNS},
        "llm": {
            **llm,
            "providers": LLM_PROVIDERS,
        },
    }


def build_index_html() -> str:
    template = UI_TEMPLATE_PATH.read_text(encoding="utf-8")
    template = template.replace('/ui/dashboard.css"', f'{_ui_asset_url("dashboard.css")}"')
    template = template.replace('/ui/dashboard.js"', f'{_ui_asset_url("dashboard.js")}"')
    defaults = json.dumps(build_defaults_payload(), ensure_ascii=False).replace("<", r"\u003c")
    return template.replace("__DEFAULTS__", defaults)


def _ui_asset_url(relative_path: str) -> str:
    path = (UI_ROOT / relative_path).resolve()
    try:
        path.relative_to(UI_ROOT.resolve())
    except ValueError:
        return "/ui/" + relative_path.strip("/")
    cache_key = int(path.stat().st_mtime) if path.exists() else 0
    return "/ui/" + relative_path.strip("/") + f"?v={cache_key}"


def _result_file_url(path: Path | None) -> str | None:
    if path is None or not path.exists():
        return None
    try:
        relative_path = path.resolve().relative_to((PROJECT_ROOT / "results").resolve())
    except ValueError:
        return None
    cache_key = int(path.stat().st_mtime)
    return "/results/" + "/".join(relative_path.parts) + f"?v={cache_key}"


def _display_workspace_path(path: str | None) -> str | None:
    if not path:
        return None
    try:
        relative_path = Path(path).resolve().relative_to(WORKSPACE_ROOT)
        return relative_path.as_posix()
    except (ValueError, OSError):
        return path


def _build_preview_payload(result_dir: str | None, metrics: dict[str, Any] | None = None) -> dict[str, Any] | None:
    if not result_dir:
        return None

    root = Path(result_dir)
    if not root.exists():
        return None

    return build_runtime_preview_payload(
        root,
        metrics or {},
        url_builder=_result_file_url,
        path_builder=_display_workspace_path,
    )


def _resolve_preview_result_dir(value: str | None) -> Path | None:
    text = str(value or "").strip()
    if not text:
        return None

    parsed = urlparse(text)
    if parsed.path.startswith("/results/"):
        return _result_run_root(PROJECT_ROOT / parsed.path.removeprefix("/").replace("/", os.sep))

    raw_path = Path(parsed.path or text)
    for base in (PROJECT_ROOT, PROJECT_ROOT.parent, WORKSPACE_ROOT):
        root = _result_run_root(base / raw_path)
        if root is not None:
            return root
    return None


def _result_run_root(path: Path) -> Path | None:
    try:
        resolved = path.resolve()
    except (OSError, ValueError, RuntimeError):
        return None
    results_root = (PROJECT_ROOT / "results").resolve()
    try:
        relative = resolved.relative_to(results_root)
    except ValueError:
        return None
    if not relative.parts:
        return None
    return results_root / relative.parts[0]


def _resolve_static_path(base: Path, relative: str) -> Path | None:
    """Keep each route inside its own tree, including through symlinks."""
    try:
        root = base.resolve()
        path = (root / relative).resolve()
        return path if path.is_relative_to(root) and path.is_file() else None
    except (OSError, ValueError, RuntimeError):
        return None


def _preview_fields(result_dir: str | None, metrics: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "result_dir": _display_workspace_path(result_dir),
        "result_dir_url": _result_file_url(Path(result_dir)) if result_dir else None,
        "preview": _build_preview_payload(result_dir, metrics),
    }


def _result_files(result: AgentResult) -> dict[str, str | None]:
    files = {}
    for name in (
        "curriculum_json", "candidate_json", "candidate_zmx", "candidate_png",
        "final_json", "final_zmx", "summary_report_file", "metrics_file", "log_file",
    ):
        path = getattr(result, name)
        files[name] = _display_workspace_path(path)
        files[name + "_url"] = _result_file_url(Path(path)) if path else None
    return files


def _apply_llm_config(payload: dict[str, Any]) -> None:
    config = payload.get("llm")
    if not isinstance(config, dict):
        return
    mapping = {
        "base_url": "LENSBOT_OPENAI_BASE_URL",
        "api_key": "LENSBOT_OPENAI_API_KEY",
        "model": "LENSBOT_OPENAI_MODEL",
        "temperature": "LENSBOT_OPENAI_TEMPERATURE",
    }
    for key, env_name in mapping.items():
        value = config.get(key)
        if value in (None, ""):
            continue
        os.environ[env_name] = str(value)


def _normalize_budgets(payload: dict[str, Any], defaults: LensDesignParams) -> dict[str, Any]:
    """Prefer nested stage budgets while accepting legacy flat input fields."""
    normalized = dict(payload)
    for stage, prefix in (("curriculum", ""), ("fine_tune", "fine_tune_")):
        values = dict(payload.get(stage) or {})
        stage_defaults = getattr(defaults, stage)
        for field_name in ("iterations", "spp", "test_per_iter"):
            values.setdefault(field_name, payload.get(prefix + field_name, getattr(stage_defaults, field_name)))
        normalized[stage] = {key: value for key, value in values.items() if value is not None}
    return normalized


def _start_run(payload: dict[str, Any]) -> str:
    run_id = uuid.uuid4().hex[:10]
    state = RunState(run_id=run_id)
    with RUNS_LOCK:
        RUNS[run_id] = state

    def worker() -> None:
        started_at = time.monotonic()
        try:
            state.publish({"event": "progress", **TimelineCatalog().event("run.received").for_trace()})
            _apply_llm_config(payload)
            agent = build_agent()
            run_payload = _normalize_budgets(payload, agent.default_params)
            agent_input = build_agent_input(PROJECT_ROOT, payload=run_payload)
            _cli_task_line("光学设计平台已就绪。")

            result = agent.run(
                agent_input,
                progress_cb=lambda payload: state.publish({"event": "progress", **payload}),
                artifact_cb=lambda path: state.publish({"event": "artifact", **_preview_fields(path)}),
                reference_cb=lambda rows: state.publish({"event": "references", "references": rows}),
                transcript_cb=lambda row: state.publish({"event": "transcript", "transcript": row}),
            )
            state.publish(
                {
                    "event": "result",
                    "ok": result.ok,
                    "summary": result.summary,
                    **_preview_fields(result.result_dir, result.metrics),
                    **_result_files(result),
                    "metrics": result.metrics,
                    "references": result.references,
                    "timeline": result.timeline,
                }
            )
            elapsed = time.monotonic() - started_at
            if result.ok:
                _cli_task_line(f"任务 {run_id} 已完成，用时 {elapsed:.1f}s。")
            else:
                _cli_task_line(f"任务 {run_id} 失败，用时 {elapsed:.1f}s。原因：{result.summary or '未返回失败原因'}")
        except Exception as exc:  # pragma: no cover - UI boundary
            elapsed = time.monotonic() - started_at
            _cli_task_line(f"任务 {run_id} 失败，用时 {elapsed:.1f}s。原因：{type(exc).__name__}: {exc}")
            state.publish({"event": "run_error", **TimelineCatalog().event("run.error", error=exc).for_trace()})
        finally:
            state.publish({"event": "done"})
            state.close()

    threading.Thread(target=worker, daemon=True).start()
    return run_id


class DashboardHandler(BaseHTTPRequestHandler):
    server_version = "LensBotDashboard/1.0"

    def _send_bytes(self, body: bytes, content_type: str, status: int = 200) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store, max-age=0")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, payload: dict[str, Any], status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self._send_bytes(body, "application/json; charset=utf-8", status)

    def do_HEAD(self) -> None:
        self._serve_page(urlparse(self.path).path)

    def _serve_page(self, path: str) -> None:
        if path == "/":
            self._send_bytes(build_index_html().encode("utf-8"), "text/html; charset=utf-8")
        elif path == "/api/defaults":
            self._json(build_defaults_payload())
        else:
            self._serve_static(path)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/preview":
            query = parse_qs(parsed.query)
            result_dir = _resolve_preview_result_dir(query.get("result_dir", [""])[0])
            if result_dir is None:
                self._json({"error": "未找到运行预览目录。"}, status=404)
                return
            self._json(_preview_fields(str(result_dir)))
            return

        if parsed.path == "/api/stream":
            query = parse_qs(parsed.query)
            run_id = query.get("run_id", [""])[0]
            last_event_id = query.get("last_event_id", [self.headers.get("Last-Event-ID", "")])[0]
            with RUNS_LOCK:
                state = RUNS.get(run_id)
            if state is None:
                self._json({"error": "未找到运行任务。"}, status=404)
                return
            self._stream_run(state, last_event_id=last_event_id)
            return

        self._serve_page(parsed.path)

    def _serve_static(self, path: str) -> None:
        for prefix, root in STATIC_ROOTS.items():
            if path.startswith(prefix):
                file_path = _resolve_static_path(root, path.removeprefix(prefix).strip("/"))
                break
        else:
            self._json({"error": "未找到请求。"}, status=404)
            return

        if file_path is None:
            self._json({"error": "未找到文件。"}, status=404)
            return

        # ES modules require a JavaScript MIME type even on machines where
        # the Windows registry associates .js with text/plain.
        mime_type = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
        if prefix == "/ui/" and file_path.suffix == ".js":
            mime_type = "text/javascript"
        elif prefix == "/ui/" and file_path.suffix == ".svg":
            mime_type = "image/svg+xml"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime_type)
        self.send_header("Content-Length", str(file_path.stat().st_size))
        if prefix == "/ui/":
            self.send_header("Cache-Control", "no-store, max-age=0")
            self.send_header("Pragma", "no-cache")
        self.end_headers()
        if self.command != "HEAD":
            with file_path.open("rb") as handle:
                copyfileobj(handle, self.wfile)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path != "/api/run":
            self._json({"error": "未找到请求。"}, status=404)
            return

        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length < 0:
                raise ValueError("negative content length")
            raw_body = self.rfile.read(content_length)
            payload = json.loads(raw_body.decode("utf-8") or "{}")
        except ValueError:
            self._json({"error": "请求数据不是有效 JSON。"}, status=400)
            return

        if not isinstance(payload, dict) or "mode" not in payload:
            self._json({"error": "缺少字段：mode"}, status=400)
            return

        run_id = _start_run(payload)
        self._json({"run_id": run_id}, status=202)

    def log_message(self, format: str, *args: object) -> None:
        return

    def _stream_run(self, state: RunState, *, last_event_id: str = "") -> None:
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        # A stream occupies the connection through the terminal event.
        self.send_header("Connection", "close")
        self.end_headers()

        try:
            index = max(0, int(last_event_id) + 1) if last_event_id != "" else 0
        except ValueError:
            index = 0
        try:
            self.wfile.write(b"retry: 1000\n\n")
            self.wfile.flush()
            while True:
                with state.condition:
                    state.condition.wait_for(lambda: index < len(state.events) or state.done, timeout=1.0)
                    pending = state.events[index:]
                    done = state.done

                # Never block publishers while writing to a slow client.
                if not pending and not done:
                    self.wfile.write(b": ping\n\n")
                for event in pending:
                    data = json.dumps(event, ensure_ascii=False)
                    chunk = f"id: {event['id']}\nevent: {event['event']}\ndata: {data}\n\n"
                    self.wfile.write(chunk.encode("utf-8"))
                self.wfile.flush()
                index += len(pending)
                if done:
                    return
        except CLIENT_DISCONNECT_ERRORS:
            return


def run_server(host: str = HOST, port: int = PORT) -> None:
    configured_port = int(os.getenv("LENSBOT_PORT", str(port)))
    server = None
    bound_port = configured_port

    for candidate in range(configured_port, configured_port + 20):
        try:
            server = ThreadingHTTPServer((host, candidate), DashboardHandler)
            bound_port = candidate
            break
        except OSError:
            continue

    if server is None:
        raise OSError(
            f"无法在 {host} 启动 LensBot 控制台。"
            f"已尝试端口 {configured_port}-{configured_port + 19}。"
        )

    print(f"LensBot 控制台已启动：http://{host}:{bound_port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
