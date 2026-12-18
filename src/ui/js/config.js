import { zh } from "./format.js";

const defaults = window.LENSBOT_DEFAULTS || {};
const defaultParams = defaults.params || {};

const providers = defaults.llm?.providers || [];
const providerMap = Object.fromEntries(providers.map((provider) => [provider.id, provider]));

let confirmedApiConfig;
let confirmedEngineConfig;
let currentMode = "";

let activeProvider;
let initialProvider = "custom";
const initialModel = defaults.llm?.model || "";
let customBaseUrl = "";
let customModel = "";

const modeButtons = [...document.querySelectorAll("#mode-toggle button")];
const nlBlock = document.getElementById("nl-block");
const paramBlock = document.getElementById("param-block");

const promptInput = document.getElementById("nl_prompt");
const promptCount = document.getElementById("prompt-count");
const modelPill = document.getElementById("model-pill");

const providerTabs = document.getElementById("llm-provider-tabs");
const providerButtons = providers.map(({ id, label }) => {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.provider = id;
  button.textContent = label;
  button.addEventListener("click", () => selectProvider(id));
  return button;
});

const baseUrlInput = document.getElementById("llm_base_url");
const modelInput = document.getElementById("llm_model");

function selectTab(buttons, key, value) {
  for (const button of buttons) {
    const selected = button.dataset[key] === value;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  }
}

function setMode(mode = "natural") {
  currentMode = mode;
  selectTab(modeButtons, "mode", mode);
  const natural = mode === "natural";
  promptCount.hidden = !natural;
  nlBlock.hidden = !natural;
  paramBlock.hidden = natural;
}

function normalizeUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "").toLowerCase();
}

function urlHost(value) {
  try {
    return new URL(String(value || "").trim()).hostname.toLowerCase();
  } catch (_error) {
    return "";
  }
}

function providerUrlMatches(providerId, baseUrl) {
  const providerUrl = normalizeUrl(providerMap[providerId]?.base_url);
  if (!providerUrl || !baseUrl) return false;
  return providerUrl === baseUrl || urlHost(providerUrl) === urlHost(baseUrl);
}

function showProvider(id) {
  activeProvider = id;
  selectTab(providerButtons, "provider", id);
  modelInput.placeholder = providerMap[id]?.model_placeholder || providerMap.custom?.model_placeholder || "";
}

function syncProviderTabs(preferredId) {
  const url = normalizeUrl(textValue("llm_base_url"));
  const active = preferredId && providerUrlMatches(preferredId, url)
    ? preferredId
    : providers.find(({ id }) => providerUrlMatches(id, url))?.id || "custom";
  showProvider(active);
  return active;
}

function selectProvider(id) {
  if (activeProvider === "custom") {
    customBaseUrl = baseUrlInput.value.trim();
    customModel = modelInput.value.trim();
  }
  const provider = providerMap[id];
  if (id === "custom" || !provider?.base_url) {
    setInputValue("llm_base_url", customBaseUrl);
    setInputValue("llm_model", customModel);
    baseUrlInput.focus();
  } else {
    setInputValue("llm_base_url", provider.base_url);
    setInputValue("llm_model", id === initialProvider ? initialModel : provider.default_model);
  }
  showProvider(id);
  markDraft("api");
}

function setInputValue(id, value) {
  const input = document.getElementById(id);
  if (input) input.value = value ?? "";
}

function numberValue(id) {
  const input = document.getElementById(id);
  if (!input || input.value === "") return undefined;
  const value = Number(input.value);
  return Number.isFinite(value) ? value : undefined;
}

function textValue(id) {
  const input = document.getElementById(id);
  return input ? input.value.trim() : "";
}

// Both directions use the same mapping. Some curriculum IDs predate the nested payload.
const stageFields = {
  curriculum: {
    iterations: "iterations", spp: "spp", test_per_iter: "test_per_iter",
    num_ring: "curriculum_num_ring", num_arm: "curriculum_num_arm",
  },
  fine_tune: {
    iterations: "fine_tune_iterations", spp: "fine_tune_spp", test_per_iter: "fine_tune_test_per_iter",
    num_ring: "fine_tune_num_ring", num_arm: "fine_tune_num_arm",
  },
};

function readStage(stage) {
  return Object.fromEntries(Object.entries(stageFields[stage]).map(([key, id]) => [key, numberValue(id)]));
}

function fillDefaults() {
  const params = defaultParams;
  const llm = defaults.llm || {};
  setInputValue("foclen", params.foclen ?? 50);
  setInputValue("fov", params.fov ?? 43);
  setInputValue("fnum", params.fnum ?? 3.0);
  setInputValue("bfl", params.bfl ?? 18);
  setInputValue("thickness", params.thickness ?? 75);
  setInputValue("llm_base_url", llm.base_url || "");
  setInputValue("llm_model", llm.model || "");
  setInputValue("llm_temperature", llm.temperature ?? 0.3);
  setInputValue("optimization_max_turns", defaults.optimization?.max_turns ?? 50);
  setInputValue("engine_seed", params.seed);
  setInputValue("engine_lr_scale", params.lr_scale ?? 1.0);
  customBaseUrl = llm.provider === "custom" ? (llm.base_url || "") : "";
  customModel = llm.provider === "custom" ? (llm.model || "") : "";
  initialProvider = syncProviderTabs(llm.provider || "");
  for (const [stage, fields] of Object.entries(stageFields)) {
    for (const [key, id] of Object.entries(fields)) {
      const fallback = key === "iterations" ? (stage === "curriculum" ? 2000 : 5000) : "";
      setInputValue(id, params[stage]?.[key] ?? fallback);
    }
  }
}

function readApiConfig() {
  return {
    max_turns: numberValue("optimization_max_turns"),
    llm: {
      base_url: textValue("llm_base_url"),
      api_key: textValue("llm_api_key"),
      model: textValue("llm_model"),
      temperature: numberValue("llm_temperature"),
    },
  };
}

function readEngineConfig() {
  return {
    seed: numberValue("engine_seed"),
    lr_scale: numberValue("engine_lr_scale"),
    curriculum: readStage("curriculum"),
    fine_tune: readStage("fine_tune"),
  };
}

function showConfirmedModel() {
  modelPill.textContent = confirmedApiConfig.llm.model || zh.modelMissing;
  modelPill.title = confirmedApiConfig.llm.base_url;
}

function confirmConfig(kind) {
  const panel = document.getElementById(`${kind}-config-panel`);
  for (const input of panel.querySelectorAll("input")) {
    if (!input.reportValidity()) return;
  }
  if (kind === "api") {
    confirmedApiConfig = readApiConfig();
    showConfirmedModel();
    confirmedApiConfig.max_turns_is_limit = confirmedApiConfig.max_turns !== null;
  } else {
    confirmedEngineConfig = readEngineConfig();
  }
  document.getElementById(`${kind}-config-status`).textContent = "已确认，下次运行生效（当前页面）";
}

export function readRunPayload() {
  return {
    mode: currentMode,
    nl_prompt: promptInput.value,
    foclen: Number(document.getElementById("foclen").value),
    fov: Number(document.getElementById("fov").value),
    fnum: Number(document.getElementById("fnum").value),
    bfl: Number(document.getElementById("bfl").value),
    thickness: Number(document.getElementById("thickness").value),
    ...confirmedApiConfig,
    ...confirmedEngineConfig,
  };
}

function updatePromptCount() {
  promptCount.textContent = `${Array.from(promptInput.value).length} 字`;
}

export function initConfig() {
  updatePromptCount();
  promptInput.addEventListener("input", updatePromptCount);
  modeButtons.forEach((button) => button.addEventListener("click", () => setMode(button.dataset.mode)));
  providerTabs.replaceChildren(...providerButtons);
  baseUrlInput.addEventListener("input", () => {
    if (syncProviderTabs() === "custom") customBaseUrl = baseUrlInput.value.trim();
  });
  modelInput.addEventListener("input", () => {
    if (activeProvider === "custom") customModel = modelInput.value.trim();
  });

  fillDefaults();
  confirmedApiConfig = readApiConfig();
  confirmedEngineConfig = readEngineConfig();
  for (const kind of ["api", "engine"]) {
    document.getElementById(`${kind}-config-panel`).addEventListener("input", () => markDraft(kind));
    document.getElementById(`confirm-${kind}-config`).addEventListener("click", () => confirmConfig(kind));
  }
  showConfirmedModel();
  setMode(document.querySelector("#mode-toggle button.active")?.dataset.mode);
}

function markDraft(kind) {
  document.getElementById(`${kind}-config-status`).textContent = "有未确认修改，下次运行仍使用已确认配置";
}
