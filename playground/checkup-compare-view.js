// checkup-compare-view.js — 「改完再檢一次」的畫面：前後對照表、新版命中的問題、下載對照圖。
import { h } from "./dom.js";
import { buildReport, compareCheckups, formatPct } from "./checkup-compare.js";
import { downloadReport } from "./checkup-report.js";

const MAX_ISSUES = 30;

const show = (row, v) => (v === null ? "—" : row.percent ? `${v}%` : v.toLocaleString());

function deltaText(row) {
  if (row.before === null || row.after === null) return "";
  const d = row.after - row.before;
  if (d === 0) return "不變";
  const unit = row.percent ? " 個百分點" : "";
  return d > 0 ? `+${d}${unit}` : `−${Math.abs(d)}${unit}`;
}

function tokensChange({ delta, pct }) {
  if (delta === 0) return "不變";
  const abs = Math.abs(delta).toLocaleString();
  return `${delta > 0 ? "+" : "−"}${abs}（${formatPct(pct)}）`;
}

function compareTable(c) {
  return h(
    "table",
    { class: "compare-table" },
    h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "項目"), h("th", { scope: "col" }, "改之前"), h("th", { scope: "col" }, "改之後"), h("th", { scope: "col" }, "變化"))),
    h(
      "tbody",
      {},
      h("tr", {}, h("th", { scope: "row" }, "tokens"), h("td", { class: "mono" }, c.tokens.before.toLocaleString()), h("td", { class: "mono" }, c.tokens.after.toLocaleString()), h("td", { class: "mono" }, tokensChange(c.tokens))),
      c.rows.map((row) =>
        h("tr", {}, h("th", { scope: "row" }, row.label), h("td", { class: "mono" }, show(row, row.before)), h("td", { class: "mono" }, show(row, row.after)), h("td", { class: "mono" }, deltaText(row))),
      ),
    ),
  );
}

function newIssuesBlock(issues) {
  if (!issues.length) return h("p", { class: "verdict-note" }, "✅ 新版沒有新增或改寫後仍命中的問題");
  const shown = issues.slice(0, MAX_ISSUES);
  return [
    h("h3", { class: "compare-subhead" }, `新版新增或改寫後仍命中的問題（${issues.length}）`),
    h("p", { class: "hint" }, "以「同一類別、同一句話」比對：AI 只改了幾個字的句子也會列在這裡。"),
    h(
      "ul",
      { class: "checkup-rows" },
      shown.map((x) =>
        h("li", { class: "checkup-row" }, h("span", { class: "checkup-line mono" }, `L${x.line}`), h("code", { class: "checkup-text mono" }, x.text), h("span", { class: "checkup-note" }, x.label)),
      ),
    ),
    issues.length > shown.length ? h("p", { class: "verdict-note" }, `還有 ${issues.length - shown.length} 筆沒列出`) : null,
  ];
}

function downloadBlock(c) {
  const status = h("p", { class: "hint", "aria-live": "polite" });
  const button = h("button", { type: "button", class: "button" }, "下載對照圖（PNG）");
  button.addEventListener("click", async () => {
    status.textContent = await downloadReport(buildReport(c));
  });
  return h("div", { class: "compare-download" }, button, h("p", { class: "hint" }, "圖上只有數字（tokens 與各項問題數），沒有規則原文、段落標題或行號，可以放心分享。"), status);
}

/**
 * @param {HTMLElement} container 對照結果的容器
 * @param {string} beforeText 原本的規則檔
 * @param {string} afterText AI 改好的新版
 */
export function renderCompare(container, beforeText, afterText) {
  if (!beforeText.trim() || !afterText.trim()) {
    container.replaceChildren();
    return;
  }
  const c = compareCheckups(beforeText, afterText);
  // replaceChildren 會把 null 印成文字，先濾掉
  const parts = [compareTable(c), newIssuesBlock(c.newIssues), downloadBlock(c)].flat().filter(Boolean);
  container.replaceChildren(...parts);
}
