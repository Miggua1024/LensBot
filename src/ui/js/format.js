export const zh = {
  idle: "空闲",
  running: "运行中",
  done: "完成",
  error: "错误",
  waitTask: "描述镜头的成像需求，或直接设置目标参数。",
  pendingTitle: "等待运行",
  runningTitle: "正在生成",
  imagePendingTitle: "等待图像",
  refsEmpty: "运行后显示最多 3 个核心参考案例。",
  filesEmpty: "运行后显示结果文件。",
  metricsEmpty: "运行后显示性能指标。",
  artifactsEmpty: "运行后显示分析产物。",
  runningText: "运行中...",
  creatingRun: "正在创建设计任务并连接实时输出。",
  createFailed: "创建任务失败。",
  designDone: "设计完成，结果已更新。",
  runFailed: "运行失败。",
  reconnecting: "实时连接中断，正在重连。",
  modelMissing: "模型未配置",
  imageWaiting: "等待图像...",
  zemaxPending: "Zemax 分析未完成：",
  currentSnapshot: "当前镜头优化快照",
  snapshotPending: "运行后流式显示当前优化快照。",
  reportEmpty: "运行完成后，这里会显示光学镜头设计总结报告。",
};

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function renderEmptyState(message, { title = zh.pendingTitle, tone = "pending" } = {}) {
  return `
    <div class="empty-state empty-state--${tone}">
      <span class="empty-state-mark" aria-hidden="true"></span>
      <span class="empty-state-title">${escapeHtml(title)}</span>
      <p>${escapeHtml(message)}</p>
    </div>
  `;
}

export function renderRunningState(message = zh.runningText) {
  return renderEmptyState(message, { title: zh.runningTitle, tone: "running" });
}

export function formatValue(value, suffix = "", digits = 2) {
  if (value === null || value === undefined || value === "") return "-";
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  return `${number.toFixed(digits).replace(/\.?0+$/, "")}${suffix}`;
}

export function firstValue(map, keys) {
  for (const key of keys) {
    if (map && map[key] !== undefined && map[key] !== null && map[key] !== "") {
      return map[key];
    }
  }
  return null;
}
