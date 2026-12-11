// checkup-view.js — 「規則檔健檢」分頁的畫面：摘要一行＋每個檢查項目一張卡片。
import { h } from "./dom.js";
import { buildDeepPrompt, runCheckup } from "./checkup.js";

const MAX_ROWS = 30;
const COPY_RESET_MS = 2000;
const HOOK_LABELS = Object.freeze({
  "commit-msg": "commit-msg hook 範例",
  "pre-commit": "pre-commit hook 範例",
  "pre-push": "pre-push hook 範例",
  "claude-code": "Claude Code hook 範例",
  block: "Claude Code 攔截範例",
});
const pct = (share) => `${Math.round(share * 100)}%`;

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
    rows: (r) => r.vague.map((x) => ({ line: x.line, text: x.text, note: x.matched.join("、"), detail: `改寫方向：${x.direction}` })),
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
    advice: "一次都不能漏的事，寫在文字裡只是建議。改成 hook，沒過就擋下來；擋住之後，規則檔裡這行可以縮短或刪掉。展開看範例，指令照你的專案調整。",
    rows: (r) => r.hook.map((x) => ({ line: x.line, text: x.text, fix: x.fix, fixNote: x.fixNote, fixLabel: HOOK_LABELS[x.kind] })),
  },
  {
    title: "可能沒寫理由",
    advice: "這些是要求或禁令，但沒看到原因。補上原因或踩過的坑，遇到模糊的情況 AI 才判斷得了要不要套用。事實清單、操作步驟不檢查。",
    rows: (r) => r.noReason.map((x) => ({ line: x.line, text: x.text })),
  },
  {
    title: "每段載入成本",
    advice: "每一段每次開工都會讀進去。佔比高的段落，確認是不是每次都需要；只跟特定模組有關的可以按需載入，流程可以做成 skill。要怎麼拆，交給上方的深度健檢 prompt 判斷。",
    rows: (r) =>
      r.sections.map((x) => ({
        line: x.line,
        text: x.title,
        note: `約 ${x.tokens.toLocaleString()} tokens（${pct(x.share)}）`,
        detail: x.heavy ? "佔比高：確認是否每次開工都需要" : "",
      })),
    // 排行本身不是問題，只有標了「佔比高」才用警示色
    isWarning: (r) => r.sections.some((x) => x.heavy),
    passText: () => "沒有找到段落標題",
  },
  {
    title: "重複",
    advice: "同一件事只寫一次。",
    rows: (r) => r.duplicates.map((x) => ({ line: x.lines[0], text: x.text, note: `第 ${x.lines.join("、")} 行`, detail: x.fix })),
  },
]);

/** 複製範例；剪貼簿不能用時改成選取文字 */
async function copyFix(button, pre) {
  try {
    await navigator.clipboard.writeText(pre.textContent);
    button.textContent = "已複製";
  } catch {
    const range = document.createRange();
    range.selectNodeContents(pre);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    button.textContent = "已選取，請按 Ctrl／⌘＋C";
  }
  setTimeout(() => { button.textContent = "複製"; }, COPY_RESET_MS);
}

function fixBlock(row) {
  const pre = h("pre", { class: "checkup-fix-code mono" }, row.fix);
  const button = h("button", { type: "button", class: "button button-ghost checkup-fix-copy" }, "複製");
  button.addEventListener("click", () => copyFix(button, pre));
  return h(
    "details",
    { class: "checkup-detail checkup-fix" },
    h("summary", {}, row.fixLabel || "範例"),
    row.fixNote ? h("p", { class: "checkup-fix-note" }, row.fixNote) : null,
    pre,
    button,
  );
}

function hitRow(row) {
  return h(
    "li",
    { class: "checkup-row" },
    h("span", { class: "checkup-line mono" }, `L${row.line}`),
    h("code", { class: "checkup-text mono" }, row.text.trim()),
    row.note ? h("span", { class: "checkup-note" }, row.note) : null,
    row.detail ? h("p", { class: "checkup-detail" }, row.detail) : null,
    row.fix ? fixBlock(row) : null,
    !row.fix && row.fixNote ? h("p", { class: "checkup-detail" }, row.fixNote) : null,
  );
}

function itemCard(item, result) {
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
 * @param {HTMLElement} [next] 摘要下方「下一步」區塊，沒有內容時隱藏
 */
export function renderCheckup(container, summary, text, next) {
  const result = runCheckup(text);
  if (next) next.hidden = result.empty;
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
    return "已複製。貼到你平常用的 AI（Claude、Cursor、ChatGPT…），它會先給矛盾清單與修改提案，你確認後再給改好的完整檔。";
  } catch {
    fallback.hidden = false;
    fallback.value = prompt;
    fallback.select();
    return "瀏覽器不允許自動複製，已選取「你的規則檔」下方的 prompt 文字，請按 Ctrl／⌘＋C。";
  }
}
