// checkup.js — 規則檔健檢：只用確定性規則檢查 CLAUDE.md／AGENTS.md 這類規則檔。
// 純函式、不碰 DOM、不連網。判斷依據是 rules/writing/lean-instructions.md；
// 語意判斷（這條拿掉會不會做錯）不在這裡做，交給 buildDeepPrompt 產生的 prompt。

const VAGUE_ZH = ["盡量", "儘量", "盡可能", "儘可能", "適當", "視情況", "多加注意", "乾淨", "易讀", "注意安全", "好的程式碼"];
const VAGUE_EN = ["clean code", "best practices?", "properly", "appropriate(?:ly)?", "try to", "as needed", "readable", "be careful"];
const VAGUE_EN_RE_ALL = new RegExp(`\\b(?:${VAGUE_EN.join("|")})\\b`, "gi");

// 「絕對」只算「絕對不／絕對禁止」：單獨的「絕對」常是「絕對路徑」，會誤報
const EMPHASIS_RE = /\b(?:IMPORTANT|MUST|NEVER|ALWAYS|CRITICAL)\b|一定要|務必|絕不|絕對不|絕對禁止/g;
const EMPHASIS_LIMIT = 2;

// 強調詞只認大寫（小寫 important 多半是一般英文）；時機詞 before 不分大小寫
const HOOK_TRIGGER_RE = /\b(?:IMPORTANT|MUST|NEVER|ALWAYS|CRITICAL)\b|一定要|務必|絕不|絕對不|絕對禁止|每次|之前|前一定/;
const HOOK_TIMING_EN_RE = /\bbefore\b/i;
const HOOK_ACTION_RE = /跑測試|\brun (?:the )?tests?\b|\blint\b|\bformat\b|commit 前|push 前/i;
const INLINE_CODE_RE = /`[^`]+`/;

const REASON_RE = /因為|為什麼|避免|以免|否則|不然|曾|事故|\bbecause\b|\bso that\b|\bto avoid\b|\botherwise\b|\brationale\b|\bwhy\b|\breasons?\b/i;
const LIST_ITEM_RE = /^(\s*)(?:[-*+]|\d+[.)])\s+/;
const HEADING_RE = /^(#{1,6})\s+\S/;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;
// 「- `npm test`：跑測試」「- docs/a.md：說明」「- [架構](docs/a.md)」這類速查或連結清單，不是規則
const REFERENCE_ITEM_RE = /^(?:`[^`]+`|\[[^\]]+\]\([^)]*\)|[\w.-]*\/[\w./-]*|[\w-]+\.[a-z]{1,5})\s*(?:[:：—–]|$)/i;
// 冒號後面是禁令或要求的，是規則不是速查（例：「- `any`：禁止使用」）
const DIRECTIVE_RE = /禁止|不要|不可|不得|必須|一律|一定要|務必|\b(?:never|must|always|don't|do not)\b/i;
const YAML_KEY_RE = /^[\w-]+\s*:/;
const LONG_SECTION_LINES = 40;
const CHECKBOX_RE = /^\[[ xX]\]\s/;
// 「**怎麼做：**」這類粗體小標，各段都會出現，不算重複
const BOLD_LABEL_RE = /^\*\*[^*]+\*\*\s*[:：]?$|^\*\*[^*]+[:：]\*\*$/;

const CJK_RE = /[　-〿㐀-鿿豈-﫿＀-￯]/g;

/** 把反引號與「」內的字換成空白，避免引用或指令被當成規則用語 */
function maskQuoted(line) {
  return line.replace(/`[^`]*`/g, (m) => " ".repeat(m.length)).replace(/「[^」]*」/g, (m) => " ".repeat(m.length));
}

/** 開頭的 YAML frontmatter 結束在第幾行（沒有回傳 -1）：要有 key: 行、不能有 Markdown 標題 */
function frontmatterEnd(rows) {
  if (rows[0]?.trim() !== "---") return -1;
  const end = rows.findIndex((t, i) => i > 0 && t.trim() === "---");
  if (end < 0) return -1;
  const body = rows.slice(1, end);
  return body.some((t) => YAML_KEY_RE.test(t)) && !body.some((t) => HEADING_RE.test(t)) ? end : -1;
}

/** 逐行標記是否不屬於規則本文：程式碼區塊（含 fence 行）與開頭的 YAML frontmatter */
function markNonProse(rows) {
  const fmEnd = frontmatterEnd(rows);
  let fence = null; // 開啟中的 fence，例如 "```" 或 "````"；要同字元、長度不小於它才關閉
  return rows.map((text, i) => {
    if (i <= fmEnd) return true;
    const m = FENCE_RE.exec(text);
    if (!fence) {
      if (m) fence = m[1];
      return Boolean(m);
    }
    if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !text.trim().slice(m[1].length).trim()) fence = null;
    return true;
  });
}

function estimateTokens(text) {
  const cjk = (text.match(CJK_RE) || []).length;
  return cjk + Math.ceil((text.length - cjk) / 4);
}

const hit = (row) => ({ line: row.line, text: row.text });

function findVague(rows) {
  return rows
    .map((row) => {
      const masked = maskQuoted(row.text);
      const matched = [
        ...VAGUE_ZH.filter((word) => masked.includes(word)),
        ...[...masked.matchAll(VAGUE_EN_RE_ALL)].map((m) => m[0]),
      ];
      return { ...hit(row), matched };
    })
    .filter((x) => x.matched.length > 0);
}

function findEmphasis(rows) {
  const hits = rows.flatMap((row) =>
    [...maskQuoted(row.text).matchAll(EMPHASIS_RE)].map((m) => ({ ...hit(row), match: m[0] })),
  );
  return { count: hits.length, hits, flagged: hits.length > EMPHASIS_LIMIT };
}

function findHookCandidates(rows) {
  return rows
    .filter((row) => {
      const masked = maskQuoted(row.text);
      const trigger = HOOK_TRIGGER_RE.test(masked) || HOOK_TIMING_EN_RE.test(masked);
      return trigger && (INLINE_CODE_RE.test(row.text) || HOOK_ACTION_RE.test(masked));
    })
    .map(hit);
}

/** 每一行屬於第幾個標題段落（第一個標題之前算 0） */
function sectionIds(rows) {
  let id = 0;
  return rows.map((row) => (HEADING_RE.test(row.text) ? ++id : id));
}

/**
 * 清單項目（含縮排續行）裡沒有任何理由詞的，標成「可能沒寫理由」。
 * 段落本文（不是清單、沒有縮排的行，例如「**為什麼：**…」）寫了理由，整段的清單都算有理由。
 */
function findNoReason(rows) {
  const sections = sectionIds(rows);
  const reasoned = new Set(
    rows
      .map((row, i) => ({ row, section: sections[i] }))
      .filter(({ row }) => !LIST_ITEM_RE.test(row.text) && !HEADING_RE.test(row.text) && !/^\s/.test(row.text) && REASON_RE.test(row.text))
      .map(({ section }) => section),
  );
  const result = [];
  for (const [i, row] of rows.entries()) {
    const item = LIST_ITEM_RE.exec(row.text);
    if (!item || reasoned.has(sections[i])) continue;
    const content = row.text.slice(item[0].length);
    if ((REFERENCE_ITEM_RE.test(content) && !DIRECTIVE_RE.test(content)) || CHECKBOX_RE.test(content)) continue;
    const indent = item[1].length;
    let block = row.text;
    let prev = row;
    for (const next of rows.slice(i + 1)) {
      // 中間隔著程式碼區塊（被濾掉的行）就不算續行
      if (next.index !== prev.index + 1) break;
      if (!next.text.trim() || LIST_ITEM_RE.test(next.text) || HEADING_RE.test(next.text)) break;
      if (next.text.length - next.text.trimStart().length <= indent) break;
      block += `\n${next.text}`;
      prev = next;
    }
    if (!REASON_RE.test(block)) result.push(hit(row));
  }
  return result;
}

/** 標題底下的非空行數（含程式碼）超過上限的段落；段落到下一個任意層級標題為止，程式碼區塊內的 # 不算標題 */
function findLongSections(rows) {
  const sections = [];
  let current = null;
  for (const row of rows) {
    if (!row.nonProse && HEADING_RE.test(row.text)) {
      current = { line: row.line, title: row.text.trim(), bodyLines: 0 };
      sections.push(current);
    } else if (current && row.text.trim()) {
      current.bodyLines += 1;
    }
  }
  return sections.filter((s) => s.bodyLines > LONG_SECTION_LINES);
}

const normalize = (text) => text.replace(LIST_ITEM_RE, "").replace(/\s+/g, " ").trim().toLowerCase();

/** 正規化後相同、而且有實際文字（不是只有符號或數字）的行 */
function findDuplicates(rows) {
  const seen = new Map();
  for (const row of rows) {
    if (BOLD_LABEL_RE.test(row.text.trim())) continue;
    const key = normalize(row.text);
    if (!/[\p{L}]{2,}/u.test(key.replace(/\d+/g, ""))) continue;
    seen.set(key, [...(seen.get(key) || []), row]);
  }
  return [...seen.values()]
    .filter((group) => group.length > 1)
    .map((group) => ({ text: group[0].text.trim(), lines: group.map((r) => r.line) }));
}

/**
 * @param {string} text 規則檔全文
 */
export function runCheckup(text) {
  const texts = text.split(/\r?\n/);
  const nonProse = markNonProse(texts);
  const all = texts.map((t, index) => ({ line: index + 1, index, text: t, nonProse: nonProse[index] }));
  const prose = all.filter((row) => !row.nonProse);
  const nonEmpty = all.filter((row) => row.text.trim());
  const findings = {
    vague: findVague(prose),
    emphasis: findEmphasis(prose),
    hook: findHookCandidates(prose),
    noReason: findNoReason(prose),
    longSections: findLongSections(all),
    duplicates: findDuplicates(prose.filter((row) => row.text.trim())),
  };
  return {
    empty: nonEmpty.length === 0,
    stats: {
      lines: nonEmpty.length,
      chars: text.length,
      tokens: estimateTokens(text),
      flaggedLines: countFlaggedLines(findings),
    },
    ...findings,
  };
}

/** 有任何一項命中的不重複行數；強調詞只在超過門檻時才算 */
function countFlaggedLines(f) {
  const lines = [
    ...f.vague.map((x) => x.line),
    ...(f.emphasis.flagged ? f.emphasis.hits.map((x) => x.line) : []),
    ...f.hook.map((x) => x.line),
    ...f.noReason.map((x) => x.line),
    ...f.longSections.map((x) => x.line),
    ...f.duplicates.flatMap((x) => x.lines),
  ];
  return new Set(lines).size;
}

/**
 * 產生「深度健檢」prompt：使用者貼回自己的 AI，由它做語意判斷。
 * @param {string} text 規則檔全文
 */
export function buildDeepPrompt(text) {
  return [
    "請幫我健檢下面這份 AI 規則檔（CLAUDE.md／AGENTS.md 這類每次都會載入的檔案）。",
    "",
    "逐條判斷，每一條都問：「拿掉這一行，你會不會做錯？」",
    "結論只能是以下四種之一：",
    "- 保留：拿掉你就可能做錯。",
    "- 改寫：方向對但太籠統，請附上具體、可檢查的寫法。",
    "- 建議刪除：說明為什麼拿掉也不會做錯。",
    "- 待你確認：你沒有把握的，標這個，不要替我決定刪除。",
    "",
    "另外：",
    "- 一次都不能漏的事（例如 commit 前跑測試），建議改成 hook，並說明要掛在哪個時機。",
    "- 沒有寫理由的規則，提醒我補上理由或當初踩過的坑。",
    "",
    "用表格輸出：行號、原文、結論、理由。最後一句總結：幾條保留、幾條改寫、幾條建議刪除、幾條待確認。",
    "",
    "----- 規則檔開始 -----",
    text,
    "----- 規則檔結束 -----",
  ].join("\n");
}
