import { zh, escapeHtml, firstValue, formatValue, renderEmptyState, renderRunningState } from "./format.js";
import { renderOptimizationStages, resetOptimization } from "./optimization.js";

const metrics = document.getElementById("metrics");
const artifacts = document.getElementById("artifacts");

const initialStructure = document.getElementById("initial-structure");
const currentSnapshot = document.getElementById("current-snapshot");
const lensStageGallery = document.getElementById("lens-stage-gallery");
const references = document.getElementById("references");
const fileMeta = document.getElementById("file-meta");
const reportStage = document.getElementById("report-stage");
const reportOpen = document.getElementById("report-open");
const reportDownload = document.getElementById("report-download");

function renderMetricCards(metricMap) {
  const groups = [
    {
      title: "DeepLens",
      items: [
        [["deeplens_efl_mm"], "有效焦距", " mm", 2],
        [["deeplens_fnum"], "工作 F 数", "", 2],
        [["deeplens_fov_deg"], "视场", " deg", 2],
        [["deeplens_distortion_pct_edge"], "边缘畸变", " %", 2],
        [["deeplens_mtf50_edge_tan_cy_mm"], "边缘几何 MTF50", " cy/mm", 2],
        [["deeplens_spot_valid_pct_edge"], "边缘有效光线", " %", 1],
        [["deeplens_rms_spot_um_edge"], "边缘 RMS 光斑", " um", 2],
        [["deeplens_rms_spot_um_max"], "最大 RMS 光斑", " um", 2],
      ],
    },
    {
      title: "Zemax",
      items: [
        [["zemax_efl_mm"], "有效焦距", " mm", 2],
        [["zemax_fnum"], "近轴工作 F 数", "", 2],
        [["zemax_fov_deg"], "视场", " deg", 2],
        [["zemax_distortion_pct_edge"], "边缘畸变", " %", 2],
        [["zemax_geometric_mtf50_edge_tan_cy_mm"], "边缘几何 MTF50", " cy/mm", 2],
        [["zemax_mtf50_edge_tan_cy_mm"], "边缘衍射 FFT MTF50", " cy/mm", 2],
        [["zemax_spot_rms_edge_um"], "边缘 RMS 光斑", " um", 2],
        [["zemax_spot_rms_max_um"], "最大 RMS 光斑", " um", 2],
      ],
    },
  ];

  const hasAnyMetric = groups.some((group) =>
    group.items.some(([keys]) => firstValue(metricMap, keys) !== null)
  );
  if (!hasAnyMetric) {
    metrics.innerHTML = renderEmptyState(zh.metricsEmpty);
    return;
  }

  const html = groups.map((group) => {
    const rows = group.items.map(([keys, label, suffix, digits]) => {
      const value = firstValue(metricMap, keys);
      return `<div class="metric"><span>${escapeHtml(label)}</span><strong>${escapeHtml(formatValue(value, suffix, digits))}</strong></div>`;
    }).join("");
    return `<div class="metric-column"><h3 class="metric-source">${escapeHtml(group.title)}</h3><div class="metric-grid">${rows}</div></div>`;
  }).join("");

  metrics.innerHTML = html;
}

function renderFileMeta(result) {
  const preview = result.preview || {};
  const rows = [
    ["最终数据", result.final_json, result.final_json_url],
    ["Zemax 镜头文件", result.final_zmx, result.final_zmx_url],
    ["结果证据", preview.evidence_path, preview.evidence_url],
    ["摘要报告", result.summary_report_file, result.summary_report_file_url],
    ["指标文件", result.metrics_file, result.metrics_file_url],
    ["运行日志", result.log_file, result.log_file_url],
  ];
  fileMeta.innerHTML = rows
    .filter(([, path]) => path)
    .map(([label, path, url]) => `
      <div class="list-item">
        <h4>${escapeHtml(label)}</h4>
        <p class="file-path">${url ? `<a class="file-link mono" href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${escapeHtml(path)}</a>` : escapeHtml(path)}</p>
      </div>
    `).join("") || renderEmptyState(zh.filesEmpty);
}

function renderReport(result) {
  const report = (result?.preview?.artifacts || []).find((item) => item.role === "html_review_report");
  const url = report?.url || "";
  if (!reportStage || !reportOpen || !reportDownload) return;
  for (const link of [reportOpen, reportDownload]) {
    link.classList.toggle("disabled", !url);
    link.setAttribute("aria-disabled", String(!url));
    if (url) link.href = url;
    else link.removeAttribute("href");
  }
  if (!url) {
    reportStage.innerHTML = result?.ok === false
      ? renderEmptyState(result.summary || zh.runFailed, { title: "运行未完成，未生成设计报告", tone: "error" })
      : renderEmptyState(zh.reportEmpty);
    return;
  }

  const frame = document.createElement("iframe");
  frame.className = "report-frame";
  frame.title = "光学镜头设计总结报告";
  frame.addEventListener("load", () => {
    // Match the viewer to the app without changing the original HTML or its print styles.
    const doc = frame.contentDocument;
    if (!doc?.querySelector("main.paper")) return;
    const style = doc.createElement("link");
    style.rel = "stylesheet";
    style.href = new URL("../report-preview.css", import.meta.url).href;
    doc.head.append(style);
  });
  frame.src = url;
  reportStage.replaceChildren(frame);
}

function renderImage(title, url) {
  return url
    ? `<img class="result-image" src="${escapeHtml(url)}" alt="${escapeHtml(title)}">`
    : renderEmptyState(zh.imageWaiting, { title: zh.imagePendingTitle, tone: "image" });
}

export function renderReferences(rows) {
  const candidates = (rows || []).filter(row => row.inspected || row.selected || row.applied).slice(0, 3);
  if (!candidates.length) {
    references.innerHTML = renderEmptyState(zh.refsEmpty);
    return;
  }
  references.innerHTML = `
    <div class="case-candidate-grid">
      ${candidates.map((row, index) => {
        const detail = row.selection_rationale || row.design_rationale || row.description || row.snippet || "";
        return `
          <div class="case-candidate-card">
            <div class="case-candidate-head">
              <strong>${escapeHtml(row.case_id || row.candidate_id || `案例 ${index + 1}`)}</strong>
              <span>${escapeHtml(row.applied ? "已应用" : (row.selected ? "已选中" : "已检索"))}</span>
            </div>
            <p>${escapeHtml(row.title || row.category || "参考案例")}</p>
            ${detail ? `<details><summary>案例说明</summary><p>${escapeHtml(detail)}</p></details>` : ""}
          </div>
        `;
      }).join("")}
    </div>
  `;
}

function renderCompletionNarrative(result, preview) {
  const stageLabel = preview.final_image_url
    ? "最终优化结果"
    : (preview.candidate_image_url ? "当前最佳候选" : (preview.curriculum_image_url ? "课程学习候选" : "初始结构"));
  const summary = String(result.summary || "").replace(/\s+/g, " ").trim();
  const fallback = preview.final_image_url
    ? "优化已完成，最终总结将在结果产物写入后显示。"
    : "候选结果已导出，智能体仍可继续分析、微调或调整策略。";
  return `
    <div class="completion-narrative">
      <span>${escapeHtml(stageLabel)}</span>
      <p>${escapeHtml(summary || fallback)}</p>
    </div>
  `;
}

function renderCompletionSummary(result, preview) {
  const snapshotUrl = preview.final_image_url || preview.candidate_image_url || preview.curriculum_image_url || preview.starting_image_url;
  if (!snapshotUrl) return renderEmptyState("运行后显示关键结果摘要。");
  const metricMap = result.metrics || {};
  const evidenceItems = (preview.evidence?.sections || []).flatMap((section) => section.items || []);
  const rows = evidenceItems.length
    ? evidenceItems.slice(0, 6).map((item) => [
        item.label || item.key,
        formatValue(item.primary?.value, item.unit ? ` ${item.unit}` : "", 2),
      ])
    : [
        ["焦距", preview.foclen_display],
        ["F 数", preview.fnum_display],
        ["视场", preview.fov_display],
        ["边缘 RMS", formatValue(firstValue(metricMap, ["deeplens_rms_spot_um_edge", "spot_rms_um_edge"]), " um", 2)],
      ].filter(([, value]) => value && value !== "-");
  return `
    <div class="completion-summary">
      <div class="completion-thumb">
        ${renderImage("优化结果摘要", snapshotUrl)}
      </div>
      ${renderCompletionNarrative(result, preview)}
      <div class="completion-chip-grid">
        ${(rows.length ? rows : [["指标", "等待写入"]]).map(([label, value]) => `
          <div class="completion-chip">
            <span>${escapeHtml(label)}</span>
            <strong>${escapeHtml(value || "-")}</strong>
          </div>
        `).join("")}
      </div>
      <button type="button" class="result-link-action" data-view-jump="results">查看完整结果</button>
    </div>
  `;
}

function renderArtifacts(result, { renderFinalDesign = true } = {}) {
  const preview = result.preview || {};
  const figures = preview.zemax_figures || [];
  const snapshot = preview.current_image_url || preview.curriculum_image_url || preview.starting_image_url;
  const hasImages = snapshot || preview.candidate_image_url || preview.final_image_url || figures.length;
  renderOptimizationStages(preview.optimization_stages || [], preview.deeplens_progress);
  renderFileMeta(result);

  if (hasImages) {
    updateImage(initialStructure, "初始结构", preview.starting_image_url);
    updateImage(currentSnapshot, zh.currentSnapshot, snapshot);
  } else if (renderFinalDesign) {
    initialStructure.innerHTML = renderEmptyState("运行后显示初始结构。");
    currentSnapshot.innerHTML = renderEmptyState(zh.snapshotPending);
  }
  if (renderFinalDesign) lensStageGallery.innerHTML = renderCompletionSummary(result, preview);

  if (figures.length) {
    const panels = figures.map(figure => {
      const title = figure.title || "Zemax 图表";
      const subtitle = figure.subtitle || "由 final.zmx 生成";
      const wide = figure.role === "zemax_spot_diagram" ? "zemax-wide" : "";
      return `
        <div class="${wide}">
          <div class="result-head">
            <h4>${escapeHtml(title)}</h4>
            <p>${escapeHtml(subtitle)}</p>
          </div>
          ${renderImage(title, figure.url)}
        </div>`;
    });
    artifacts.innerHTML = `<div class="zemax-strip">${panels.join("")}</div>`;
  } else if (preview.zemax_error) {
    artifacts.innerHTML = renderEmptyState(`${zh.zemaxPending}${preview.zemax_error}`, {
      title: zh.imagePendingTitle, tone: "image",
    });
  } else {
    artifacts.innerHTML = renderEmptyState(zh.artifactsEmpty);
  }
}

function updateImage(panel, title, url) {
  if (url && panel.querySelector("img")?.getAttribute("src") === url) return;
  panel.innerHTML = renderImage(title, url);
}

const resultPanels = [
  [metrics, zh.metricsEmpty], [artifacts, zh.artifactsEmpty], [references, zh.refsEmpty],
  [fileMeta, zh.filesEmpty], [currentSnapshot, zh.snapshotPending],
  [initialStructure, "运行后显示初始结构。"], [lensStageGallery, "运行后显示关键结果摘要。"],
];

export function resetResults(running = false) {
  resetOptimization();
  for (const [panel, message] of resultPanels) {
    panel.innerHTML = running ? renderRunningState() : renderEmptyState(message);
  }
  renderReport(null);
  if (running) reportStage.innerHTML = renderRunningState("正在整理光学镜头设计总结报告...");
}

export function showRunError(message) {
  for (const [panel] of resultPanels) {
    if (panel.querySelector(":scope > .empty-state--running")) {
      panel.innerHTML = renderEmptyState(message, { title: "运行未完成", tone: "error" });
    }
  }
  renderReport({ ok: false, summary: message });
}

export function showPreview(payload) {
  renderArtifacts(payload, { renderFinalDesign: false });
  if (payload.metrics) renderMetricCards(payload.metrics);
}

export function showResult(payload) {
  renderMetricCards(payload.metrics || {});
  renderArtifacts(payload);
  renderReport(payload);
  renderReferences(payload.references || []);
}
