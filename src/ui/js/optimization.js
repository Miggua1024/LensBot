import { renderEmptyState } from "./format.js";
import {
  transcriptEventsFromStage, renderOptimizationProgress, renderTranscriptEvent, renderTranscriptEvents,
} from "./transcript.js";

const optimizationStages = document.getElementById("optimization-stages");
const optimizationProgressPanel = document.getElementById("optimization-progress-panel");

let selectedOptimizationTurn = null;
let lastSnapshot;

export function resetOptimization() {
  selectedOptimizationTurn = null;
  lastSnapshot = null;
  renderOptimizationStages([]);
}

export function renderOptimizationStages(stages, liveProgress = null) {
  // Keep focus, selections and open details intact on unchanged polls.
  const snapshot = JSON.stringify([stages, liveProgress]);
  if (snapshot === lastSnapshot) return;
  lastSnapshot = snapshot;
  const groups = stages.filter(Boolean).filter(({ data }) =>
    [data?.transcript_events, data?.agent_events, data?.react_events].some(events => Array.isArray(events) && events.length)
  );
  if (!groups.length) {
    optimizationProgressPanel.replaceChildren();
    optimizationStages.innerHTML = renderEmptyState("运行后显示优化智能体的原生消息、工具调用和工具结果。");
    return;
  }

  const state = captureTranscriptViewState();
  const transcripts = groups.map(transcriptEventsFromStage);
  const count = Math.max(0, ...groups.map(stage => Number(stage.data.turn_count) || 0));
  optimizationProgressPanel.innerHTML = renderOptimizationProgress(transcripts.flat(), count, selectedOptimizationTurn);
  optimizationStages.innerHTML = transcripts.filter(events => events.length).map(events =>
    `<div class="transcript-card">${renderTranscriptEvents(events, liveProgress)}</div>`
  ).join("");
  restoreTranscriptViewState(state);
}

function ensureTranscriptStream() {
  const existing = optimizationStages.querySelector(".transcript-stream");
  if (existing) return existing;
  optimizationStages.innerHTML = '<div class="transcript-card"><div class="transcript-stream"></div></div>';
  return optimizationStages.querySelector(".transcript-stream");
}

function findAssistantMessageArticle(messageId) {
  if (!messageId) return null;
  return Array.from(optimizationStages.querySelectorAll(".transcript-entry--assistant[data-message-id]"))
    .find((entry) => entry.dataset.messageId === messageId) || null;
}

export function handleTranscriptPayload(payload) {
  const event = payload?.transcript || payload;
  if (!event || event.kind !== "assistant_message") return;
  const text = String(event.text || event.delta || "");
  if (!text.trim()) return;
  lastSnapshot = null;
  const messageId = String(event.message_id || "").trim();
  const stream = ensureTranscriptStream();
  if (!stream) return;
  const wasAtBottom = optimizationStages.scrollTop + optimizationStages.clientHeight >= optimizationStages.scrollHeight - 32;
  let article = findAssistantMessageArticle(messageId);
  if (!article) {
    stream.insertAdjacentHTML("beforeend", renderTranscriptEvent(event));
    article = findAssistantMessageArticle(messageId) || stream.lastElementChild;
  }
  const paragraph = article?.querySelector("p");
  if (paragraph) paragraph.textContent = text.trim();
  if (wasAtBottom) optimizationStages.scrollTop = optimizationStages.scrollHeight;
}

function captureTranscriptViewState() {
  const detailScrollTops = {};
  const turnJumpStrip = optimizationProgressPanel?.querySelector(".turn-jump-strip");
  optimizationStages.querySelectorAll(".trace-details[data-detail-key]").forEach((details) => {
    const pre = details.querySelector("pre");
    if (pre && pre.scrollTop > 0) {
      detailScrollTops[details.dataset.detailKey] = pre.scrollTop;
    }
  });
  return {
    openDetailKeys: [...optimizationStages.querySelectorAll(".trace-details[open][data-detail-key]")]
      .map((details) => details.dataset.detailKey)
      .filter(Boolean),
    detailScrollTops,
    scrollTop: optimizationStages.scrollTop,
    turnJumpScrollLeft: turnJumpStrip?.scrollLeft || 0,
    windowX: window.scrollX,
    windowY: window.scrollY,
  };
}

function restoreTranscriptViewState(state) {
  const openDetailKeys = new Set(state.openDetailKeys || []);
  if (openDetailKeys.size) {
    optimizationStages.querySelectorAll(".trace-details[data-detail-key]").forEach((details) => {
      if (openDetailKeys.has(details.dataset.detailKey)) details.open = true;
      const pre = details.querySelector("pre");
      const scrollTop = state.detailScrollTops?.[details.dataset.detailKey];
      if (pre && Number.isFinite(scrollTop)) pre.scrollTop = scrollTop;
    });
  }
  optimizationStages.scrollTop = Number(state.scrollTop) || 0;
  const turnJumpStrip = optimizationProgressPanel?.querySelector(".turn-jump-strip");
  const turnJumpScrollLeft = Number(state.turnJumpScrollLeft);
  if (turnJumpStrip && Number.isFinite(turnJumpScrollLeft)) {
    turnJumpStrip.scrollLeft = turnJumpScrollLeft;
  }
  if (Number.isFinite(state.windowX) && Number.isFinite(state.windowY)) {
    window.scrollTo(state.windowX, state.windowY);
  }
}

function scrollTranscriptTurnIntoView(turnJump) {
  const turn = Number(turnJump.dataset.turnAnchor);
  if (!Number.isInteger(turn) || turn < 0) return;
  selectedOptimizationTurn = turn;
  for (const button of optimizationProgressPanel.querySelectorAll(".turn-jump")) {
    button.classList.toggle("is-active", button === turnJump);
    button.setAttribute("aria-pressed", String(button === turnJump));
  }
  const target = optimizationStages.querySelector(`[data-turn="${turn}"]`);
  if (!target) return;

  const viewportRect = optimizationStages.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const scrollMarginTop = Number.parseFloat(window.getComputedStyle(target).scrollMarginTop) || 0;
  const top = optimizationStages.scrollTop + targetRect.top - viewportRect.top - scrollMarginTop;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  optimizationStages.scrollTo({ top: Math.max(0, top), behavior: reduced ? "auto" : "smooth" });
}

optimizationProgressPanel.addEventListener("click", (event) => {
  const button = event.target.closest("[data-turn-anchor]");
  if (button) scrollTranscriptTurnIntoView(button);
});
