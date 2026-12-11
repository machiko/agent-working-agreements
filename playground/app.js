// app.js — 規則檔健檢的進入點：綁定輸入框、範例、複製按鈕與「改完再檢一次」。
// 貼上的內容只放在記憶體，不寫進網址、不存 localStorage、不送網路。
import { copyDeepPrompt, renderCheckup } from "./checkup-view.js";
import { renderCompare } from "./checkup-compare-view.js";
import { SAMPLE_RULES } from "./checkup-sample.js";

const RENDER_DELAY_MS = 120;

const $ = (id) => document.getElementById(id);

let checkupText = "";
let afterText = "";
let renderTimer = 0;

function render() {
  renderCheckup($("checkup-results"), $("checkup-summary"), checkupText, $("checkup-next"));
  // 還沒貼原本的規則檔時，不顯示「改完再檢一次」，維持「貼規則或按範例」單一焦點
  $("checkup-compare").hidden = !checkupText.trim();
  renderCompare($("checkup-compare-result"), checkupText, afterText);
}

function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(render, RENDER_DELAY_MS);
}

function loadSample() {
  const input = $("checkup-input");
  if (input.value.trim() && !window.confirm("要用範例取代你目前貼上的內容嗎？")) return;
  input.value = SAMPLE_RULES;
  checkupText = SAMPLE_RULES;
  render();
  input.focus();
}

function init() {
  // 舊版有分頁，分享連結會帶 #<base64> 狀態；現在只剩一頁，直接拿掉，避免使用者再把它分享出去
  if (location.hash) history.replaceState(null, "", `${location.pathname}${location.search}`);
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
  $("checkup-copy").addEventListener("click", async () => {
    $("checkup-copy-status").textContent = await copyDeepPrompt(checkupText, $("checkup-prompt"));
  });
  $("checkup-copy-main").addEventListener("click", async () => {
    $("checkup-copy-main-status").textContent = await copyDeepPrompt(checkupText, $("checkup-prompt"));
  });
  render();
}

init();
