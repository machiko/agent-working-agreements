// checkup-view.js — 「規則檔健檢」分頁的畫面：摘要一行＋每個檢查項目一張卡片。
import { h } from "./dom.js";
import { buildDeepPrompt, runCheckup } from "./checkup.js";
import { DEFAULT_LANG, t } from "./i18n.js";

const MAX_ROWS = 30;
const COPY_RESET_MS = 2000;
const pct = (share) => `${Math.round(share * 100)}%`;

/** 同一行命中多個強調詞時合併成一列，命中詞放在備註 */
function groupByLine(hits, sep) {
  const byLine = new Map();
  for (const x of hits) {
    const row = byLine.get(x.line) || { line: x.line, text: x.text, words: [] };
    byLine.set(x.line, { ...row, words: [...row.words, x.match] });
  }
  return [...byLine.values()].map((row) => ({ line: row.line, text: row.text, note: row.words.join(sep) }));
}

/** 每個檢查項目：標題、建議做法、從結果取出命中的行。文字一律從字典取 */
function buildItems(lang) {
  const tr = (key, vars) => t(lang, key, vars);
  const sep = tr("list.sep");
  return [
    {
      title: tr("item.vague.title"),
      advice: () => tr("item.vague.advice"),
      rows: (r) => r.vague.map((x) => ({ line: x.line, text: x.text, note: x.matched.join(sep), detail: tr("item.vague.direction", { text: x.direction }) })),
    },
    {
      title: tr("item.emphasis.title"),
      advice: (r) => tr("item.emphasis.advice", { count: r.emphasis.count }),
      rows: (r) => (r.emphasis.flagged ? groupByLine(r.emphasis.hits, sep) : []),
      // 徽章顯示總處數，跟「共 N 處」一致（同一行多個詞會合併成一列）
      badge: (r) => r.emphasis.count,
      passText: (r) => tr("item.emphasis.pass", { count: r.emphasis.count }),
    },
    {
      title: tr("item.hook.title"),
      advice: () => tr("item.hook.advice"),
      rows: (r) => r.hook.map((x) => ({ line: x.line, text: x.text, fix: x.fix, fixNote: x.fixNote, fixLabel: tr(`fix.label.${x.kind}`) })),
    },
    {
      title: tr("item.noReason.title"),
      advice: () => tr("item.noReason.advice"),
      rows: (r) => r.noReason.map((x) => ({ line: x.line, text: x.text })),
    },
    {
      title: tr("item.sections.title"),
      advice: () => tr("item.sections.advice"),
      rows: (r) =>
        r.sections.map((x) => ({
          line: x.line,
          text: x.title,
          note: tr("item.sections.note", { tokens: x.tokens.toLocaleString(), pct: pct(x.share) }),
          detail: x.heavy ? tr("item.sections.heavy") : "",
        })),
      // 排行本身不是問題，只有標了「佔比高」才用警示色
      isWarning: (r) => r.sections.some((x) => x.heavy),
      passText: () => tr("item.sections.pass"),
    },
    {
      title: tr("item.duplicates.title"),
      advice: () => tr("item.duplicates.advice"),
      rows: (r) => r.duplicates.map((x) => ({ line: x.lines[0], text: x.text, note: tr("item.duplicates.note", { lines: x.lines.join(sep) }), detail: x.fix })),
    },
  ];
}

/** 複製範例；剪貼簿不能用時改成選取文字 */
async function copyFix(button, pre, lang) {
  try {
    await navigator.clipboard.writeText(pre.textContent);
    button.textContent = t(lang, "fix.copied");
  } catch {
    const range = document.createRange();
    range.selectNodeContents(pre);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    button.textContent = t(lang, "fix.selected");
  }
  setTimeout(() => { button.textContent = t(lang, "fix.copy"); }, COPY_RESET_MS);
}

function fixBlock(row, lang) {
  const pre = h("pre", { class: "checkup-fix-code mono" }, row.fix);
  const button = h("button", { type: "button", class: "button button-ghost checkup-fix-copy" }, t(lang, "fix.copy"));
  button.addEventListener("click", () => copyFix(button, pre, lang));
  return h(
    "details",
    { class: "checkup-detail checkup-fix" },
    h("summary", {}, row.fixLabel || t(lang, "fix.label.default")),
    row.fixNote ? h("p", { class: "checkup-fix-note" }, row.fixNote) : null,
    pre,
    button,
  );
}

function hitRow(row, lang) {
  return h(
    "li",
    { class: "checkup-row" },
    h("span", { class: "checkup-line mono" }, `L${row.line}`),
    h("code", { class: "checkup-text mono" }, row.text.trim()),
    row.note ? h("span", { class: "checkup-note" }, row.note) : null,
    row.detail ? h("p", { class: "checkup-detail" }, row.detail) : null,
    row.fix ? fixBlock(row, lang) : null,
    !row.fix && row.fixNote ? h("p", { class: "checkup-detail" }, row.fixNote) : null,
  );
}

function itemCard(item, result, lang) {
  const rows = item.rows(result);
  const ok = rows.length === 0;
  const warning = item.isWarning ? item.isWarning(result) : !ok;
  const shown = rows.slice(0, MAX_ROWS);
  return h(
    "article",
    { class: `verdict ${warning ? "verdict-deny" : "verdict-allow"}` },
    h(
      "div",
      { class: "verdict-head" },
      h("span", { class: "verdict-badge mono" }, ok ? "OK" : String(item.badge ? item.badge(result) : rows.length)),
      h("span", { class: "verdict-command" }, item.title),
    ),
    ok
      ? h("p", { class: "verdict-note" }, `✅ ${item.passText ? item.passText(result) : t(lang, "card.pass")}`)
      : [
          h("p", { class: "verdict-reason" }, item.advice(result)),
          h("ul", { class: "checkup-rows" }, shown.map((row) => hitRow(row, lang))),
          rows.length > shown.length ? h("p", { class: "verdict-note" }, t(lang, "card.more", { n: rows.length - shown.length })) : null,
        ],
  );
}

/**
 * @param {HTMLElement} container 結果卡片的容器
 * @param {HTMLElement} summary 摘要一行
 * @param {string} text 使用者貼上的規則檔
 * @param {HTMLElement} [next] 摘要下方「下一步」區塊，沒有內容時隱藏
 * @param {string} [lang] 介面語言
 */
export function renderCheckup(container, summary, text, next, lang = DEFAULT_LANG) {
  const result = runCheckup(text, lang);
  if (next) next.hidden = result.empty;
  if (result.empty) {
    summary.textContent = t(lang, "summary.empty");
    container.replaceChildren();
    return;
  }
  const { lines, chars, tokens, flaggedLines } = result.stats;
  summary.textContent = t(lang, "summary.stats", { lines, chars: chars.toLocaleString(), tokens: tokens.toLocaleString(), flagged: flaggedLines });
  container.replaceChildren(...buildItems(lang).map((item) => itemCard(item, result, lang)));
}

/**
 * 複製深度健檢 prompt；剪貼簿不能用時（例如非 HTTPS）改成選取文字讓使用者自己複製。
 * @param {string} text 使用者貼上的規則檔
 * @param {HTMLTextAreaElement} fallback 放 prompt 的備用欄位
 * @param {string} [lang] prompt 與狀態文字的語言
 * @returns {Promise<string>} 給使用者看的狀態文字
 */
export async function copyDeepPrompt(text, fallback, lang = DEFAULT_LANG) {
  if (!text.trim()) return t(lang, "copy.empty");
  const prompt = buildDeepPrompt(text, lang);
  try {
    await navigator.clipboard.writeText(prompt);
    fallback.hidden = true;
    return t(lang, "copy.done");
  } catch {
    fallback.hidden = false;
    fallback.value = prompt;
    fallback.select();
    return t(lang, "copy.fallback");
  }
}
