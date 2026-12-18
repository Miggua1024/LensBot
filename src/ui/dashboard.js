import { initConfig, readRunPayload } from "./js/config.js";
import { escapeHtml, zh } from "./js/format.js";
import { handleTranscriptPayload } from "./js/optimization.js";
import { renderReferences, resetResults, showPreview, showResult, showRunError } from "./js/results.js";
import { startSession } from "./js/session.js";

let session;
let lastTimelineText = "";
let runStartTime = null;
let elapsedTimer = null;

const runBtn = document.getElementById("run-btn");
const resetBtn = document.getElementById("reset-btn");
const statusCopy = document.getElementById("status-copy");
const statusState = document.getElementById("status-state");
const elapsedPill = document.getElementById("elapsed-pill");
const timeline = document.getElementById("timeline");
const eventCount = document.getElementById("event-count");

const main = document.querySelector("main");
const pageTitle = document.getElementById("page-title");
const placeholder = document.querySelector(".page-placeholder");
const viewButtons = [...document.querySelectorAll(".header-nav [data-view]")];
const aliases = { monitor: "run", sources: "run", gallery: "results", files: "results", "metrics-view": "results" };
let activePage = document.getElementById("view-run");

function syncPlaceholder() {
  const message = activePage.dataset.empty;
  const show = statusState.dataset.state === "idle" && Boolean(message);
  placeholder.hidden = !show;
  activePage.hidden = show;
  if (show) placeholder.querySelector("p").textContent = message;
}

function setView(viewId) {
  const requested = Object.hasOwn(aliases, viewId) ? aliases[viewId] : viewId;
  const tab = viewButtons.find(button => button.dataset.view === requested) || viewButtons[0];
  const target = tab.dataset.view;
  pageTitle.textContent = tab.dataset.title;
  main.dataset.page = target;
  activePage.classList.remove("active");
  activePage = document.getElementById("view-" + target);
  activePage.classList.add("active");
  syncPlaceholder();
  viewButtons.forEach((button) => {
    const selected = button === tab;
    button.classList.toggle("active", selected);
    if (selected) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  if (window.location.hash !== `#${target}`) {
    history.replaceState(null, "", `#${target}`);
  }
}

function setStatus(label, detail) {
  const key = String(label || "idle").toLowerCase();
  statusState.textContent = zh[key] || label || zh.idle;
  statusCopy.textContent = detail || "";
  statusCopy.title = detail || "";
  statusState.dataset.state = key;
  syncPlaceholder();
  if (!timeline.childElementCount) {
    eventCount.textContent = key === "running" ? "连接中…" : "";
  }
}

function formatElapsed(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts = hours ? [hours, minutes, seconds] : [minutes, seconds];
  return parts.map(part => String(part).padStart(2, "0")).join(":");
}

function refreshElapsed() {
  if (!runStartTime || !elapsedPill) return;
  elapsedPill.textContent = formatElapsed(Date.now() - runStartTime);
}

function startElapsedTimer() {
  runStartTime = Date.now();
  refreshElapsed();
  stopElapsedTimer();
  elapsedTimer = window.setInterval(refreshElapsed, 1000);
}

function stopElapsedTimer() {
  window.clearInterval(elapsedTimer);
  elapsedTimer = null;
}

function appendTimeline(event) {
  const payload = event && typeof event === "object" ? event : { message: event };
  const text = String(payload.message || "").trim();
  if (!text || text === lastTimelineText) return;
  lastTimelineText = text;
  const item = document.createElement("li");
  item.className = "timeline-item timeline-item--" + escapeHtml(payload.level || "info");
  const title = String(payload.title || "").trim();
  const isOptimizationStart = payload.key === "workflow.node.start" && payload.fields?.node === "Optimization";
  const timestamp = formatElapsed(Date.now() - runStartTime);
  item.innerHTML = `<time>${timestamp}</time>` + (title ? "<strong>" + escapeHtml(title) + "</strong>" : "")
    + "<span>" + escapeHtml(isOptimizationStart ? "镜头优化智能体正在运行" : text) + "</span>";
  if (isOptimizationStart) {
    const action = document.createElement("button");
    action.className = "timeline-action";
    action.type = "button";
    action.textContent = "查看优化过程";
    action.dataset.viewJump = "process";
    item.appendChild(action);
  }
  const follow = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 32;
  timeline.appendChild(item);
  eventCount.textContent = `${timeline.childElementCount} 条记录`;
  if (follow) timeline.scrollTop = timeline.scrollHeight;
}

function resetTimeline() {
  timeline.replaceChildren();
  eventCount.textContent = "";
  lastTimelineText = "";
}

function finishRun() {
  stopElapsedTimer();
  refreshElapsed();
  runBtn.disabled = false;
}

function resetView() {
  session?.close();
  stopElapsedTimer();
  runStartTime = null;
  elapsedPill.textContent = "00:00";
  resetTimeline();
  resetResults();
  runBtn.disabled = false;
  setStatus("idle", zh.waitTask);
}

function startRun() {
  session?.close();
  runBtn.disabled = true;
  setView("run");
  resetTimeline();
  resetResults(true);
  setStatus("running", zh.creatingRun);
  startElapsedTimer();

  session = startSession(readRunPayload(), {
    progress(payload) {
      appendTimeline(payload);
      setStatus("running", payload.message);
    },
    preview: showPreview,
    transcript: handleTranscriptPayload,
    references: payload => renderReferences(payload.references || []),
    reconnecting: () => setStatus("running", zh.reconnecting),
    result(payload) {
      finishRun();
      showResult(payload);
      setStatus(payload.ok ? "done" : "error", payload.ok ? zh.designDone : payload.summary || zh.runFailed);
    },
    error(payload) {
      finishRun();
      const message = payload.message || zh.runFailed;
      appendTimeline({ title: zh.error, level: "error", ...payload, message });
      setStatus("error", message);
      showRunError(message);
    },
  });
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-view], [data-view-jump]");
  if (!button) return;
  event.preventDefault();
  setView(button.dataset.view || button.dataset.viewJump);
  window.scrollTo(0, 0);
});
window.addEventListener("hashchange", () => setView(location.hash.slice(1)));
runBtn.addEventListener("click", startRun);
resetBtn.addEventListener("click", resetView);

initConfig();
setView(location.hash.slice(1));
resetView();
