import { zh } from "./format.js";

// Each run owns its POST, EventSource and preview requests. Closing detaches
// the dashboard only. The server has no cancellation endpoint.
export function startSession(payload, handlers) {
  const controller = new AbortController();
  const { signal } = controller;
  const seen = new Set();
  let source;
  let polling;

  function close() {
    controller.abort();
    source?.close();
    polling?.abort();
  }

  function finish(callback, data) {
    if (signal.aborted) return;
    close();
    callback(data);
  }

  function artifact(data) {
    if (data.preview) handlers.preview(data);
    const directory = String(data.result_dir || data.result_dir_url || "").trim();
    if (!directory || directory === polling?.directory) return;
    polling?.abort();
    polling = pollPreview(directory, handlers.preview);
  }

  function connect(runId) {
    source = new EventSource(`/api/stream?run_id=${encodeURIComponent(runId)}`);
    const callbacks = {
      progress: handlers.progress,
      references: handlers.references,
      transcript: handlers.transcript,
      artifact,
      result: data => finish(handlers.result, data),
      run_error: data => finish(handlers.error, data),
      done: () => finish(handlers.error, { message: zh.runFailed }),
    };
    for (const [type, callback] of Object.entries(callbacks)) {
      source.addEventListener(type, event => {
        const id = event.lastEventId;
        if (signal.aborted || (id && seen.has(id))) return;
        if (id) seen.add(id);
        callback(JSON.parse(event.data));
      });
    }
    source.onerror = () => {
      if (signal.aborted) return;
      if (source.readyState === EventSource.CLOSED) {
        finish(handlers.error, { message: "实时连接已关闭，请检查工作台服务。" });
      } else {
        handlers.reconnecting();
      }
    };
  }

  async function createRun() {
    try {
      const response = await fetch("/api/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal,
      });
      const data = await response.json();
      if (signal.aborted) return;
      if (!response.ok || !data.run_id) {
        finish(handlers.error, { message: data.error || zh.createFailed });
        return;
      }
      connect(data.run_id);
    } catch {
      finish(handlers.error, { message: zh.createFailed });
    }
  }

  createRun();
  return { close };
}

// Schedule only after the previous preview settles. SSE remains authoritative.
function pollPreview(directory, onPreview) {
  const controller = new AbortController();
  const { signal } = controller;
  const url = `/api/preview?result_dir=${encodeURIComponent(directory)}`;
  let timer;

  async function poll() {
    let data;
    try {
      const response = await fetch(url, { cache: "no-store", signal });
      if (response.ok) data = await response.json();
    } catch {
      // Partial results can temporarily be unavailable during a write.
    }
    if (signal.aborted) return;
    timer = setTimeout(poll, 2500);
    if (data?.preview) onPreview(data);
  }

  poll();
  return {
    directory,
    abort() {
      clearTimeout(timer);
      controller.abort();
    },
  };
}
