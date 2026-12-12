// app.js — 規則檔健檢的進入點：決定語言、綁定輸入框、範例、複製按鈕與「改完再檢一次」。
// 貼上的內容只放在記憶體，不寫進網址、不存 localStorage、不送網路。網址只放語言參數 ?lang=。
import { copyDeepPrompt, renderCheckup } from "./checkup-view.js";
import { renderCompare } from "./checkup-compare-view.js";
import { SAMPLE_RULES, SAMPLE_RULES_EN } from "./checkup-sample.js";
import { LANGS, browserLanguages, resolveLang, t } from "./i18n.js";
import { h } from "./dom.js";

const RENDER_DELAY_MS = 120;
const HTML_LANG = Object.freeze({ "zh-Hant": "zh-Hant-TW", en: "en" });
const SAMPLES = Object.freeze({ "zh-Hant": SAMPLE_RULES, en: SAMPLE_RULES_EN });

const $ = (id) => document.getElementById(id);

let lang = resolveLang(new URLSearchParams(location.search).get("lang"), browserLanguages(navigator));
let checkupText = "";
let afterText = "";
let renderTimer = 0;

/** 字典裡的 `反引號` 顯示成程式碼字體；一律用 h() 建節點，不用 innerHTML */
function richText(text) {
  return text.split(/(`[^`]+`)/).filter(Boolean).map((part) =>
    part.startsWith("`") && part.endsWith("`") ? h("code", { class: "mono" }, part.slice(1, -1)) : part,
  );
}

function applyStaticText() {
  document.documentElement.lang = HTML_LANG[lang];
  document.title = t(lang, "page.title");
  document.querySelector('meta[name="description"]').setAttribute("content", t(lang, "page.description"));
  for (const el of document.querySelectorAll("[data-i18n]")) el.replaceChildren(...richText(t(lang, el.dataset.i18n)));
  for (const el of document.querySelectorAll("[data-i18n-placeholder]")) el.placeholder = t(lang, el.dataset.i18nPlaceholder);
  for (const el of document.querySelectorAll("[data-i18n-aria-label]")) el.setAttribute("aria-label", t(lang, el.dataset.i18nAriaLabel));
  for (const el of document.querySelectorAll("[data-lang]")) el.setAttribute("aria-pressed", String(el.dataset.lang === lang));
}

function render() {
  renderCheckup($("checkup-results"), $("checkup-summary"), checkupText, $("checkup-next"), lang);
  // 還沒貼原本的規則檔時，不顯示「改完再檢一次」，維持「貼規則或按範例」單一焦點
  $("checkup-compare").hidden = !checkupText.trim();
  renderCompare($("checkup-compare-result"), checkupText, afterText, lang);
}

function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(render, RENDER_DELAY_MS);
}

function switchLang(next) {
  if (!LANGS.includes(next) || next === lang) return;
  lang = next;
  // 只改語言參數；貼上的內容留在欄位裡，用新語言重畫
  const params = new URLSearchParams(location.search);
  params.set("lang", lang);
  history.replaceState(null, "", `${location.pathname}?${params}`);
  // 舊語言的狀態文字（例如「已複製」）不留著
  $("checkup-copy-status").textContent = "";
  $("checkup-copy-main-status").textContent = "";
  $("checkup-prompt").hidden = true;
  applyStaticText();
  render();
}

function loadSample() {
  const input = $("checkup-input");
  if (input.value.trim() && !window.confirm(t(lang, "input.sampleConfirm"))) return;
  input.value = SAMPLES[lang];
  checkupText = input.value;
  render();
  input.focus();
}

async function copyPrompt(statusId) {
  $(statusId).textContent = await copyDeepPrompt(checkupText, $("checkup-prompt"), lang);
}

function init() {
  // 舊版有分頁，分享連結會帶 #<base64> 狀態；現在只剩一頁，直接拿掉，避免使用者再把它分享出去
  if (location.hash) history.replaceState(null, "", `${location.pathname}${location.search}`);
  applyStaticText();
  // 重新整理時瀏覽器可能還原表單內容，從欄位取初始值
  checkupText = $("checkup-input").value;
  afterText = $("checkup-after").value;
  $("checkup-input").addEventListener("input", (e) => {
    checkupText = e.target.value;
    scheduleRender();
  });
  $("checkup-after").addEventListener("input", (e) => {
    afterText = e.target.value;
    scheduleRender();
  });
  $("checkup-sample").addEventListener("click", loadSample);
  $("checkup-copy").addEventListener("click", () => copyPrompt("checkup-copy-status"));
  $("checkup-copy-main").addEventListener("click", () => copyPrompt("checkup-copy-main-status"));
  for (const button of document.querySelectorAll("[data-lang]")) {
    button.addEventListener("click", () => switchLang(button.dataset.lang));
  }
  render();
}

init();
