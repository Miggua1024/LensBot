import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";

import { firstValue, formatValue } from "../src/ui/js/format.js";
import { startSession } from "../src/ui/js/session.js";
import {
  renderOptimizationProgress, renderTranscriptEvents, transcriptEventsFromStage,
} from "../src/ui/js/transcript.js";

test("metrics preserve zero and distinguish missing measurements", () => {
  const value = firstValue({ efl: "", fallback: 0 }, ["efl", "fallback"]);
  assert.equal(formatValue(value, " mm"), "0 mm");
  assert.equal(formatValue(49.48855, " mm"), "49.49 mm");
  assert.equal(formatValue(null, " mm"), "-");
});

test("legacy and native transcripts render escaped text and one-based turns", () => {
  const legacy = [{ turn: 0, thought: "<test>", action: "read", observation: "ok" }];
  for (const key of ["agent_events", "react_events"]) {
    const events = transcriptEventsFromStage({ data: { [key]: legacy } });
    const html = renderTranscriptEvents(events);
    assert.match(html, /&lt;test&gt;/);
    assert.match(html, /第 1 轮/);
    assert.match(html, /完成/);
  }
  const native = [{ kind: "assistant_message", text: "hello" }, { kind: "agent_end" }];
  const events = transcriptEventsFromStage({ data: { transcript_events: native, agent_events: legacy } });
  assert.deepEqual(events, [native[0]]);
});

test("tool results replace progress for the correct call and preserve the selected turn", () => {
  const call = { kind: "tool_call", turn: 0, tool: "deeplens_curriculum", tool_call_id: "a" };
  const progress = { tool: call.tool, label: "课程学习", percent: 52, current: 52, total: 100 };
  assert.match(renderTranscriptEvents([call], progress), /52%/);
  const events = [call, { ...call, kind: "tool_result", ok: false, observation: "<error>" }];
  const html = renderTranscriptEvents(events, progress);
  assert.doesNotMatch(html, /tool-progress/);
  assert.match(html, /异常/);
  assert.match(html, /&lt;error&gt;/);
  const turns = renderOptimizationProgress([...events, { ...call, turn: 1 }], 2, 0);
  assert.match(turns, /is-active" data-turn-anchor="0"/);
});

function mockSession(t, fetch) {
  const original = globalThis.EventSource;
  const events = [];
  let stream;
  globalThis.EventSource = class extends EventTarget {
    static CLOSED = 2;
    readyState = 0;

    constructor(url) {
      super();
      stream = this;
      this.url = url;
    }

    emit(type, id, data) {
      this.dispatchEvent(new MessageEvent(type, { lastEventId: id, data: JSON.stringify(data) }));
    }

    close() { this.readyState = this.constructor.CLOSED; }
  };
  t.after(() => { globalThis.EventSource = original; });
  t.mock.method(globalThis, "fetch", fetch);
  const handlers = {};
  for (const name of ["progress", "preview", "result", "error", "reconnecting", "transcript", "references"]) {
    handlers[name] = data => events.push([name, data]);
  }
  const session = startSession({ mode: "params" }, handlers);
  t.after(() => session.close());
  return { events, session, get stream() { return stream; } };
}

test("reset during POST ignores delayed creation, even if the transport ignores abort", async t => {
  const pending = Promise.withResolvers();
  const run = mockSession(t, () => pending.promise);
  run.session.close();
  pending.resolve(Response.json({ run_id: "old" }));
  await setImmediate();
  assert.equal(run.stream, undefined);
  assert.deepEqual(run.events, []);
});

for (const [name, fetch] of [
  ["network failure", async () => { throw new Error("offline"); }],
  ["invalid JSON", async () => new Response("bad gateway")],
]) {
  test(`${name} releases the run`, async t => {
    const run = mockSession(t, fetch);
    await setImmediate();
    assert.equal(run.events[0][0], "error");
    assert.equal(run.stream, undefined);
  });
}

test("replayed events and delayed previews cannot overwrite a final result", async t => {
  const preview = Promise.withResolvers();
  const run = mockSession(t, async url => url === "/api/run"
    ? Response.json({ run_id: "demo" }) : preview.promise);
  await setImmediate();
  const { stream } = run;
  assert.equal(stream.url, "/api/stream?run_id=demo");
  stream.emit("progress", "0", { message: "first" });
  stream.onerror();
  stream.emit("progress", "0", { message: "replayed" });
  stream.emit("artifact", "1", { result_dir: "demo" });
  stream.emit("result", "2", { ok: true });
  stream.emit("done", "3", {});
  preview.resolve(Response.json({ preview: { current_image_url: "old" } }));
  await setImmediate();
  assert.equal(stream.readyState, EventSource.CLOSED);
  assert.deepEqual(run.events.map(([type]) => type), ["progress", "reconnecting", "result"]);
});

test("a permanently closed stream ends the run instead of showing reconnecting", async t => {
  const run = mockSession(t, async () => Response.json({ run_id: "demo" }));
  await setImmediate();
  run.stream.close();
  run.stream.onerror();
  assert.equal(run.events[0][0], "error");
});

test("run errors stop the stream and preserve the server message", async t => {
  const run = mockSession(t, async () => Response.json({ run_id: "demo" }));
  await setImmediate();
  run.stream.emit("run_error", "0", { message: "engine unavailable" });
  assert.deepEqual(run.events, [["error", { message: "engine unavailable" }]]);
  assert.equal(run.stream.readyState, EventSource.CLOSED);
});
