// checkup-compare-view.js — 「改完再檢一次」的畫面：前後對照表、新版命中的問題、下載對照圖。
import { h } from "./dom.js";
import { buildReport, compareCheckups, formatPct } from "./checkup-compare.js";
import { downloadReport } from "./checkup-report.js";
import { DEFAULT_LANG, t } from "./i18n.js";

const MAX_ISSUES = 30;

const show = (row, v) => (v === null ? "—" : row.percent ? `${v}%` : v.toLocaleString());

const sign = (d) => (d > 0 ? "+" : "−");

function deltaText(row, lang) {
  if (row.before === null || row.after === null) return "";
  const d = row.after - row.before;
  if (d === 0) return t(lang, "compare.unchanged");
  if (row.percent) return t(lang, "compare.points", { sign: sign(d), n: Math.abs(d) });
  return `${sign(d)}${Math.abs(d)}`;
}

function tokensChange({ delta, pct }, lang) {
  if (delta === 0) return t(lang, "compare.unchanged");
  return t(lang, "compare.tokensChange", { sign: sign(delta), n: Math.abs(delta).toLocaleString(), pct: formatPct(pct) });
}

function compareTable(c, lang) {
  const col = (key) => h("th", { scope: "col" }, t(lang, key));
  return h(
    "table",
    { class: "compare-table" },
    h("thead", {}, h("tr", {}, col("compare.col.item"), col("compare.col.before"), col("compare.col.after"), col("compare.col.change"))),
    h(
      "tbody",
      {},
      h("tr", {}, h("th", { scope: "row" }, t(lang, "row.tokens")), h("td", { class: "mono" }, c.tokens.before.toLocaleString()), h("td", { class: "mono" }, c.tokens.after.toLocaleString()), h("td", { class: "mono" }, tokensChange(c.tokens, lang))),
      c.rows.map((row) =>
        h("tr", {}, h("th", { scope: "row" }, row.label), h("td", { class: "mono" }, show(row, row.before)), h("td", { class: "mono" }, show(row, row.after)), h("td", { class: "mono" }, deltaText(row, lang))),
      ),
    ),
  );
}

function newIssuesBlock(issues, lang) {
  if (!issues.length) return h("p", { class: "verdict-note" }, `✅ ${t(lang, "compare.noNewIssues")}`);
  const shown = issues.slice(0, MAX_ISSUES);
  return [
    h("h3", { class: "compare-subhead" }, t(lang, "compare.newIssues", { n: issues.length })),
    h("p", { class: "hint" }, t(lang, "compare.newIssuesHint")),
    h(
      "ul",
      { class: "checkup-rows" },
      shown.map((x) =>
        h("li", { class: "checkup-row" }, h("span", { class: "checkup-line mono" }, `L${x.line}`), h("code", { class: "checkup-text mono" }, x.text), h("span", { class: "checkup-note" }, x.label)),
      ),
    ),
    issues.length > shown.length ? h("p", { class: "verdict-note" }, t(lang, "card.more", { n: issues.length - shown.length })) : null,
  ];
}

function downloadBlock(c, lang) {
  const status = h("p", { class: "hint", "aria-live": "polite" });
  const button = h("button", { type: "button", class: "button" }, t(lang, "compare.download"));
  button.addEventListener("click", async () => {
    status.textContent = await downloadReport(buildReport(c, lang), lang);
  });
  return h("div", { class: "compare-download" }, button, h("p", { class: "hint" }, t(lang, "compare.downloadHint")), status);
}

/**
 * @param {HTMLElement} container 對照結果的容器
 * @param {string} beforeText 原本的規則檔
 * @param {string} afterText AI 改好的新版
 * @param {string} [lang] 介面語言
 */
export function renderCompare(container, beforeText, afterText, lang = DEFAULT_LANG) {
  if (!beforeText.trim() || !afterText.trim()) {
    container.replaceChildren();
    return;
  }
  const c = compareCheckups(beforeText, afterText, lang);
  // replaceChildren 會把 null 印成文字，先濾掉
  const parts = [compareTable(c, lang), newIssuesBlock(c.newIssues, lang), downloadBlock(c, lang)].flat().filter(Boolean);
  container.replaceChildren(...parts);
}
