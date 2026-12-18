import { escapeHtml } from "./format.js";

function isPlainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function hasDetailValue(value) {
  if (value === null || value === undefined || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isPlainObject(value)) return Object.keys(value).length > 0;
  return true;
}

function compactJson(value) {
  if (!hasDetailValue(value)) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch (_error) {
    return String(value);
  }
}

function traceDetailKey(...parts) {
  return parts.map((part) => String(part ?? "").replace(/\s+/g, " ").trim()).join(":");
}

function renderDetails(label, value, detailKey) {
  if (!hasDetailValue(value)) return "";
  return `<details class="trace-details" data-detail-key="${escapeHtml(detailKey || label)}">
    <summary>${escapeHtml(label)}</summary><pre>${escapeHtml(compactJson(value))}</pre>
  </details>`;
}

function formatTraceDuration(value) {
  if (value === null || value === undefined || value === "") return "-";
  const ms = Number(value);
  if (!Number.isFinite(ms)) return "-";
  if (ms < 1000) return Math.round(ms) + " ms";
  const seconds = ms / 1000;
  return seconds.toFixed(seconds < 10 ? 1 : 0).replace(/\.0$/, "") + " s";
}

function traceStatusLabel(status, context = "") {
  const text = String(status || "").trim().toLowerCase();
  if (text === "ok" && context === "tool-call") return "完成";
  if (text === "ok" && context === "tool-result") return "通过";
  const labels = {
    running: "运行中",
    ok: "通过",
    error: "异常",
    trace: "记录",
    done: "完成",
    completed: "完成",
    pending: "等待中",
  };
  return labels[text] || status || "记录";
}

function resultDetailPayload(event, toolResult) {
  const payload = {};
  const metricsPayload = toolResult.metrics || event.metrics;
  const artifactsPayload = toolResult.artifacts || event.artifacts;
  if (hasDetailValue(metricsPayload)) payload.metrics = metricsPayload;
  if (hasDetailValue(artifactsPayload)) payload.artifacts = artifactsPayload;
  for (const key of ["state_patch", "metadata", "error", "data"]) {
    if (hasDetailValue(toolResult[key])) payload[key] = toolResult[key];
  }
  return payload;
}

function renderTraceChips(event, toolResult) {
  const chips = [];
  const metricsPayload = toolResult.metrics || event.metrics;
  const artifactsPayload = toolResult.artifacts || event.artifacts;
  if (isPlainObject(metricsPayload) && Object.keys(metricsPayload).length) {
    chips.push(Object.keys(metricsPayload).length + " 项指标");
  }
  if (Array.isArray(artifactsPayload) && artifactsPayload.length) {
    chips.push(artifactsPayload.length + " 个产物");
  }
  if (!chips.length) return "";
  return `<div class="trace-chips">${chips.map(chip => `<span>${escapeHtml(chip)}</span>`).join("")}</div>`;
}

function eventTurn(event) {
  const value = Number(event?.turn);
  return Number.isFinite(value) ? value : 0;
}

function isOptimizationCompletionEvent(event) {
  const kind = String(event?.kind || "");
  return kind === "agent_end" || kind === "agent_error" || event?.done === true;
}

function optimizationReasoningEvents(events) {
  return (events || []).filter((event) => !isOptimizationCompletionEvent(event));
}

function optimizationProgressTurnCount(events, turnCount = 0) {
  const numericTurnCount = Math.max(0, Number(turnCount) || 0);
  const reasoningTurns = optimizationReasoningEvents(events).map(eventTurn);
  if (!reasoningTurns.length) return numericTurnCount;
  const lastReasoningTurn = Math.max(...reasoningTurns);
  const completionTurns = (events || []).filter(isOptimizationCompletionEvent).map(eventTurn);
  const lastCompletionTurn = completionTurns.length ? Math.max(...completionTurns) : -1;
  if (lastCompletionTurn > lastReasoningTurn && numericTurnCount === lastCompletionTurn + 1) {
    return lastReasoningTurn + 1;
  }
  return Math.max(numericTurnCount, lastReasoningTurn + 1);
}

function turnDisplay(turn) {
  return String(Number(turn) + 1);
}

function toolEventKey(event, payload, fallback) {
  return String(event?.tool_call_id || payload?.id || event?.result_id || event?.tool || payload?.tool || payload?.name || fallback);
}

function toolCallResultStatuses(events) {
  const statuses = new Map();
  (events || []).forEach((event) => {
    const kind = String(event?.kind || "");
    if (kind === "tool_result") {
      const toolResult = isPlainObject(event.tool_result) ? event.tool_result : {};
      const ok = event.ok ?? toolResult.ok;
      const status = ok === false ? "error" : (event.status && event.status !== "running" ? event.status : "ok");
      statuses.set(toolEventKey(event, toolResult, "tool-result"), status);
    }
  });
  return statuses;
}

function legacyEventsToTranscript(events) {
  const transcript = [];
  (events || []).forEach((event) => {
    const turn = eventTurn(event);
    const toolCall = isPlainObject(event.tool_call)
      ? event.tool_call
      : { name: event.tool || event.action || "agent", arguments: event.arguments || event.action_input || {} };
    const toolResult = isPlainObject(event.tool_result) ? event.tool_result : {};
    if (event.thought) {
      transcript.push({
        kind: "assistant_message",
        turn,
        text: event.thought,
        message_id: "legacy-message-" + turn,
      });
    }
    if (toolCall.name) {
      transcript.push({
        kind: "tool_call",
        turn,
        tool: toolCall.name,
        arguments: toolCall.arguments || {},
        tool_call: toolCall,
        tool_call_id: "legacy-tool-" + turn,
        status: event.status || "running",
      });
    }
    transcript.push({
      kind: event.done ? "agent_end" : "tool_result",
      tool_call_id: "legacy-tool-" + turn,
      turn,
      tool: toolCall.name,
      tool_result: toolResult,
      observation: event.observation || toolResult.observation || (event.done ? "Optimization agent finished." : ""),
      ok: event.ok ?? toolResult.ok,
      done: event.done,
      metrics: toolResult.metrics || event.metrics,
      artifacts: toolResult.artifacts || event.artifacts,
      duration_ms: event.duration_ms,
      data: event.data,
      status: event.status,
    });
  });
  return transcript;
}

export function transcriptEventsFromStage(stage) {
  const data = stage?.data || {};
  const nativeEvents = Array.isArray(data.transcript_events) ? data.transcript_events : [];
  if (nativeEvents.length) return nativeEvents.filter((event) => String(event?.kind || "") !== "agent_end");
  const agentEvents = Array.isArray(data.agent_events) ? data.agent_events : data.react_events;
  return legacyEventsToTranscript(Array.isArray(agentEvents) ? agentEvents : [])
    .filter((event) => String(event?.kind || "") !== "agent_end");
}

export function renderOptimizationProgress(events, turnCount, selectedTurn) {
  const turns = new Set(optimizationReasoningEvents(events).map(eventTurn));
  const count = optimizationProgressTurnCount(events, turnCount);
  if (!count) return "";
  const latest = turns.size ? Math.max(...turns) : count - 1;
  const active = Number.isInteger(selectedTurn) && selectedTurn >= 0 && selectedTurn < count
    ? selectedTurn : latest;

  const buttons = Array.from({ length: count }, (_, index) => {
    const classes = ["turn-jump"];
    if (turns.has(index)) classes.push("is-ready");
    if (index === active) classes.push("is-active");
    return `<button type="button" class="${classes.join(" ")}" data-turn-anchor="${index}"
      aria-pressed="${index === active}">${turnDisplay(index)}</button>`;
  });
  return `
    <div class="optimization-progress-label">最新轮次
      <strong class="optimization-progress-number">${turnDisplay(latest)}</strong>
    </div>
    <div class="turn-jump-strip" role="group" aria-label="优化轮次">${buttons.join("")}</div>
  `;
}

function renderToolProgress(toolName, status, progress) {
  const name = String(toolName || "").trim();
  if (!["deeplens_curriculum", "deeplens_finetune"].includes(name)) return "";
  if (String(status || "").toLowerCase() !== "running") return "";
  const matched = progress?.tool === name && progress.running !== false;
  const label = matched ? progress.label : (name === "deeplens_curriculum" ? "课程学习" : "微调");
  const current = matched && Number.isFinite(Number(progress.current)) ? Number(progress.current) : null;
  const total = matched && Number.isFinite(Number(progress.total)) ? Number(progress.total) : null;
  const percent = matched && Number.isFinite(Number(progress.percent)) ? Math.max(0, Math.min(100, Number(progress.percent))) : null;
  const percentText = percent === null ? "同步中" : `${percent.toFixed(percent < 10 ? 1 : 0).replace(/\.0$/, "")}%`;
  const countText = current !== null && total ? `${current} / ${total}` : "读取运行状态";
  const loss = matched && progress.last_losses && Number.isFinite(Number(progress.last_losses.total_loss))
    ? " · loss " + Number(progress.last_losses.total_loss).toPrecision(4)
    : "";
  const barStyle = percent === null ? "" : `style="width: ${percent}%"`;
  return `
    <div class="tool-progress${percent === null ? " is-indeterminate" : ""}">
      <div class="tool-progress-head"><span>${escapeHtml(label)}</span><strong>${percentText}</strong></div>
      <div class="tool-progress-bar"><span ${barStyle}></span></div>
      <div class="tool-progress-meta">${escapeHtml(countText + loss)}</div>
    </div>
  `;
}

function toolLine(name, status, context) {
  return `<div class="tool-call-line">
    <strong>${escapeHtml(name)}</strong><span>${escapeHtml(traceStatusLabel(status, context))}</span>
  </div>`;
}

export function renderTranscriptEvent(event, completedToolStatuses, liveProgress) {
  const turn = eventTurn(event);
  function entry(classes, avatar, title, body, messageId = "") {
    const message = messageId ? ` data-message-id="${escapeHtml(messageId)}"` : "";
    return `
      <article class="transcript-entry ${classes}" data-turn="${turn}"${message}>
        <div class="transcript-avatar">${avatar}</div>
        <div class="transcript-bubble">
          <div class="transcript-meta">第 ${turnDisplay(turn)} 轮 · ${escapeHtml(title)}</div>
          ${body}
        </div>
      </article>
    `;
  }

  if (event?.kind === "assistant_message") {
    const text = String(event.text || event.delta || "").trim();
    if (!text) return "";
    const messageId = String(event.message_id || "").trim();
    return entry("transcript-entry--assistant", "A", "智能体", `<p>${escapeHtml(text)}</p>`, messageId);
  }

  if (event?.kind === "tool_call") {
    const call = isPlainObject(event.tool_call)
      ? event.tool_call
      : { name: event.tool || event.action, arguments: event.arguments || event.action_input };
    const key = toolEventKey(event, call, "tool-call");
    const status = completedToolStatuses?.get(key) || event.status || "running";
    const name = call.name || event.tool || "tool";
    return entry("transcript-entry--tool transcript-entry--tool-call", "T", "工具调用", `
      ${toolLine(name, status, "tool-call")}
      ${renderToolProgress(name, status, liveProgress)}
      ${renderDetails("参数", call.arguments || event.arguments, traceDetailKey("tool-call", turn, key, "arguments"))}
      ${renderDetails("中间结果", event.partial_result, traceDetailKey("tool-call", turn, key, "partial-result"))}
    `);
  }

  if (event?.kind === "tool_result") {
    const result = isPlainObject(event.tool_result) ? event.tool_result : {};
    const status = (event.ok ?? result.ok) === false ? "error" : "ok";
    const key = toolEventKey(event, result, "tool-result");
    const duration = event.duration_ms === undefined ? "" : ` · ${formatTraceDuration(event.duration_ms)}`;
    const classes = `transcript-entry--tool transcript-entry--tool-result transcript-entry--${status}`;
    const detailKey = traceDetailKey("tool-result", turn, key, "result-data");
    return entry(classes, "R", `工具结果${duration}`, `
      ${toolLine(event.tool || result.tool || "result", status, "tool-result")}
      <p>${escapeHtml(event.observation || result.observation || "-")}</p>
      ${renderTraceChips(event, result)}
      ${renderDetails("结果数据", resultDetailPayload(event, result), detailKey)}
    `);
  }
  return "";
}

export function renderTranscriptEvents(events, liveProgress = null) {
  if (!events?.length) return "";
  const statuses = toolCallResultStatuses(events);
  const entries = events.map(event => renderTranscriptEvent(event, statuses, liveProgress));
  return `<div class="transcript-stream">${entries.join("")}</div>`;
}
