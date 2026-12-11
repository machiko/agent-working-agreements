// app.js — 規則檔健檢的進入點：綁定輸入框與複製按鈕。
// 貼上的內容只放在記憶體，不寫進網址、不存 localStorage、不送網路。
import { copyDeepPrompt, renderCheckup } from "./checkup-view.js";

const RENDER_DELAY_MS = 120;

const $ = (id) => document.getElementById(id);

let checkupText = "";
let checkupTimer = 0;

const render = () => renderCheckup($("checkup-results"), $("checkup-summary"), checkupText, $("checkup-next"));

function init() {
  // 舊版有分頁，分享連結會帶 #<base64> 狀態；現在只剩一頁，直接拿掉，避免使用者再把它分享出去
  if (location.hash) history.replaceState(null, "", `${location.pathname}${location.search}`);
  // 重新整理時瀏覽器可能還原表單內容，從欄位取初始值
  checkupText = $("checkup-input").value;
  $("checkup-input").addEventListener("input", (e) => {
    checkupText = e.target.value;
    clearTimeout(checkupTimer);
    checkupTimer = setTimeout(render, RENDER_DELAY_MS);
  });
  $("checkup-copy").addEventListener("click", async () => {
    $("checkup-copy-status").textContent = await copyDeepPrompt(checkupText, $("checkup-prompt"));
  });
  $("checkup-copy-main").addEventListener("click", async () => {
    $("checkup-copy-main-status").textContent = await copyDeepPrompt(checkupText, $("checkup-prompt"));
  });
  render();
}

init();
