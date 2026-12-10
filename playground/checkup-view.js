// checkup-view.js — 「規則檔健檢」分頁的畫面：摘要一行＋每個檢查項目一張卡片。
import { h } from "./dom.js";
import { buildDeepPrompt, runCheckup } from "./checkup.js";

const MAX_ROWS = 30;

/** 同一行命中多個強調詞時合併成一列，命中詞放在備註 */
function groupByLine(hits) {
  const byLine = new Map();
  for (const x of hits) {
    const row = byLine.get(x.line) || { line: x.line, text: x.text, words: [] };
    byLine.set(x.line, { ...row, words: [...row.words, x.match] });
  }
  return [...byLine.values()].map((row) => ({ line: row.line, text: row.text, note: row.words.join("、") }));
}

/** 每個檢查項目：標題、建議做法、從結果取出命中的行 */
const ITEMS = Object.freeze([
  {
    title: "太籠統，缺少可檢查的動作",
    advice: "換成具體、做了沒做看得出來的寫法（例如把「注意安全」改成「SQL 一律用參數化查詢」），或直接刪掉。",
    rows: (r) => r.vague.map((x) => ({ line: x.line, text: x.text, note: x.matched.join("、") })),
  },
  {
    title: "強調詞太多",
    advice: (r) => `共 ${r.emphasis.count} 處。「IMPORTANT」「一定要」只留給真正零例外的一兩條，到處都加就等於沒加。`,
    rows: (r) => (r.emphasis.flagged ? groupByLine(r.emphasis.hits) : []),
    // 徽章顯示總處數，跟「共 N 處」一致（同一行多個詞會合併成一列）
    badge: (r) => r.emphasis.count,
    passText: (r) => `共 ${r.emphasis.count} 處，在 2 處以內`,
  },
  {
    title: "可以改成 hook",
    advice: "一次都不能漏的事，寫在文字裡只是建議。改成 hook（例如 pre-commit），沒過就擋下來。",
    rows: (r) => r.hook.map((x) => ({ line: x.line, text: x.text })),
  },
  {
    title: "可能沒寫理由",
    advice: "補上原因或踩過的坑。沒有理由，遇到模糊的情況 AI 就判斷不了要不要套用。指令速查、連結清單已略過。",
    rows: (r) => r.noReason.map((x) => ({ line: x.line, text: x.text })),
  },
  {
    title: "段落太長",
    advice: "一段超過 40 行，考慮拆成 skill 需要時才載入，或用 paths 只在相關檔案載入。",
    rows: (r) => r.longSections.map((x) => ({ line: x.line, text: x.title, note: `${x.bodyLines} 行` })),
  },
  {
    title: "重複",
    advice: "同一件事只寫一次，留一份就好。",
    rows: (r) => r.duplicates.map((x) => ({ line: x.lines[0], text: x.text, note: `第 ${x.lines.join("、")} 行` })),
  },
]);

function hitRow(row) {
  return h(
    "li",
    { class: "checkup-row" },
    h("span", { class: "checkup-line mono" }, `L${row.line}`),
    h("code", { class: "checkup-text mono" }, row.text.trim()),
    row.note ? h("span", { class: "checkup-note" }, row.note) : null,
  );
}

function itemCard(item, result) {
  const rows = item.rows(result);
  const ok = rows.length === 0;
  const shown = rows.slice(0, MAX_ROWS);
  return h(
    "article",
    { class: `verdict ${ok ? "verdict-allow" : "verdict-deny"}` },
    h(
      "div",
      { class: "verdict-head" },
      h("span", { class: "verdict-badge mono" }, ok ? "OK" : String(item.badge ? item.badge(result) : rows.length)),
      h("span", { class: "verdict-command" }, item.title),
    ),
    ok
      ? h("p", { class: "verdict-note" }, item.passText ? `✅ ${item.passText(result)}` : "✅ 沒有發現")
      : [
          h("p", { class: "verdict-reason" }, typeof item.advice === "function" ? item.advice(result) : item.advice),
          h("ul", { class: "checkup-rows" }, shown.map(hitRow)),
          rows.length > shown.length ? h("p", { class: "verdict-note" }, `還有 ${rows.length - shown.length} 筆沒列出`) : null,
        ],
  );
}

/**
 * @param {HTMLElement} container 結果卡片的容器
 * @param {HTMLElement} summary 摘要一行
 * @param {string} text 使用者貼上的規則檔
 */
export function renderCheckup(container, summary, text) {
  const result = runCheckup(text);
  if (result.empty) {
    summary.textContent = "貼上規則檔後，這裡會列出可能需要處理的地方";
    container.replaceChildren();
    return;
  }
  const { lines, chars, tokens, flaggedLines } = result.stats;
  summary.textContent = `${lines} 行、${chars.toLocaleString()} 字元、約 ${tokens.toLocaleString()} tokens（每次開工都會讀進去）｜${flaggedLines} 行可能需要處理`;
  container.replaceChildren(...ITEMS.map((item) => itemCard(item, result)));
}

/**
 * 複製深度健檢 prompt；剪貼簿不能用時（例如非 HTTPS）改成選取文字讓使用者自己複製。
 * @param {string} text 使用者貼上的規則檔
 * @param {HTMLTextAreaElement} fallback 放 prompt 的備用欄位
 * @returns {Promise<string>} 給使用者看的狀態文字
 */
export async function copyDeepPrompt(text, fallback) {
  if (!text.trim()) return "先貼上規則檔，再複製 prompt。";
  const prompt = buildDeepPrompt(text);
  try {
    await navigator.clipboard.writeText(prompt);
    fallback.hidden = true;
    return "已複製。貼到你平常用的 AI（Claude、Cursor、ChatGPT…），它會逐條給「保留／改寫／建議刪除／待你確認」。";
  } catch {
    fallback.hidden = false;
    fallback.value = prompt;
    fallback.select();
    return "瀏覽器不允許自動複製，已選取下方文字，請按 Ctrl／⌘＋C。";
  }
}
