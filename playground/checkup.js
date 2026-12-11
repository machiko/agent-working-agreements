// checkup.js — 規則檔健檢：只用確定性規則檢查 CLAUDE.md／AGENTS.md 這類規則檔。
// 純函式、不碰 DOM、不連網。判斷依據是 rules/writing/lean-instructions.md；
// 語意判斷（這條拿掉會不會做錯）不在這裡做，交給 buildDeepPrompt 產生的 prompt。
// 檢查規則不分介面語言（中英文用詞都認）；只有產出的建議文字依 lang 取字典。
import { DEFAULT_LANG, t, tLines } from "./i18n.js";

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
// 「可能沒寫理由」只查要求或禁令；事實清單、速查、操作步驟不查。「無須／不須／毋須」不是要求
const DIRECTIVE_RE = /禁止|不要|不可|不得|(?<![無不毋])須|一律|一定要|務必|絕不|只能|請勿|\b(?:never|must|always|don't|do not|should)\b/i;
// 括號裡 4 個字以上的補充說明算理由，例如「（`queue:restart` 不足以重載程式碼）」；反引號內與連結網址的括號不算
const PAREN_RE = /[（(]([^（）()]*)[）)]/g;
const PAREN_REASON_MIN = 4;
const MD_LINK_RE = /\[[^\]]*\]\([^)]*\)/g;
// 「禁止在 commit 訊息加 `X`」「不要 push `X`」這類也適合改成 hook；「不要忘記」是提醒不是禁令
const HOOK_PROHIBIT_RE = /禁止|不要(?!忘)|不得/;
// 禁令：反引號裡是「不准做的事」，絕不能當成要跑的指令
const PROHIBIT_RE = /禁止|不要(?!忘)|不可|不得|請勿|絕不|絕對不|\b(?:never|don't|do not)\b/i;
const HOOK_GIT_RE = /\b(?:commit|push)\b/i;
// 「一定要跑 `X`」的跑：反引號前有這個字才算要執行的檢查
const RUN_VERB_RE = /跑|執行|\brun\b/i;
// 反引號裡要是 git 指令才算（`src/push-notification.ts`、`db.commit()` 不算）
const GIT_CMD_RE = /\bgit\s+(?:commit|push)\b/i;
const COMMIT_MSG_RE = /commit\s*訊息|commit message/i;
const PUSH_RE = /\bpush/i;
const COMMIT_RE = /\bcommit\b/i;
const HEAVY_MIN_TOKENS = 150;
const PROMPT_TOP_SECTIONS = 5;

// 太籠統：依命中詞給改寫方向（方向，不是可直接貼回的句子）
const VAGUE_DIRECTIONS = Object.freeze([
  { re: /盡量|儘量|盡可能|儘可能|try to/i, key: "vague.dir.tryTo" },
  { re: /適當|視情況|as needed|appropriate|properly/i, key: "vague.dir.conditional" },
  { re: /多加注意|注意安全|be careful/i, key: "vague.dir.careful" },
  { re: /乾淨|易讀|好的程式碼|clean code|readable/i, key: "vague.dir.clean" },
  { re: /best practices?/i, key: "vague.dir.bestPractice" },
]);
const YAML_KEY_RE = /^[\w-]+\s*:/;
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

function findVague(rows, lang) {
  return rows
    .map((row) => {
      const masked = maskQuoted(row.text);
      const matched = [
        ...VAGUE_ZH.filter((word) => masked.includes(word)),
        ...[...masked.matchAll(VAGUE_EN_RE_ALL)].map((m) => m[0]),
      ];
      return { ...hit(row), matched, direction: vagueDirection(matched, lang) };
    })
    .filter((x) => x.matched.length > 0);
}

function vagueDirection(matched, lang) {
  const keys = VAGUE_DIRECTIONS.filter((d) => matched.some((w) => d.re.test(w))).map((d) => d.key);
  return [...new Set(keys)].map((key) => t(lang, key)).join(t(lang, "vague.sep"));
}

function findEmphasis(rows) {
  const hits = rows.flatMap((row) =>
    [...maskQuoted(row.text).matchAll(EMPHASIS_RE)].map((m) => ({ ...hit(row), match: m[0] })),
  );
  return { count: hits.length, hits, flagged: hits.length > EMPHASIS_LIMIT };
}

function findHookCandidates(rows, lang) {
  return rows
    .filter((row) => {
      const masked = maskQuoted(row.text);
      const trigger = HOOK_TRIGGER_RE.test(masked) || HOOK_TIMING_EN_RE.test(masked);
      // 「不要替使用者 commit」這類協作規則不是 hook：要有反引號裡的對象，或明講 commit 訊息
      const prohibitGit =
        HOOK_PROHIBIT_RE.test(masked) && (HOOK_GIT_RE.test(masked) || GIT_CMD_RE.test(row.text)) && (INLINE_CODE_RE.test(row.text) || COMMIT_MSG_RE.test(masked));
      return prohibitGit || (trigger && (INLINE_CODE_RE.test(row.text) || HOOK_ACTION_RE.test(masked)));
    })
    .map((row) => {
      const kind = hookKind(row.text);
      return { ...hit(row), kind, ...hookFix(kind, firstInlineCode(row.text), lang) };
    });
}

/**
 * 有禁令詞就預設當禁令（寧可只給攔截範例，也不能把不准做的指令拿去執行）。
 * 唯一例外：反引號前面有「跑／執行／run」而且沒有禁令詞，例如
 * 「commit 前一定要跑 `npm test`，失敗就不要 commit」，這是必跑檢查。
 */
function isProhibition(line) {
  const masked = maskQuoted(line);
  if (!PROHIBIT_RE.test(masked)) return false;
  const codeAt = line.indexOf("`");
  if (codeAt < 0) return true;
  const before = masked.slice(0, codeAt);
  return PROHIBIT_RE.test(before) || !RUN_VERB_RE.test(before);
}

function hookKind(line) {
  const masked = maskQuoted(line);
  if (COMMIT_MSG_RE.test(masked)) return "commit-msg";
  if (isProhibition(line)) return "block";
  if (PUSH_RE.test(masked)) return "pre-push";
  if (COMMIT_RE.test(masked)) return "pre-commit";
  return "claude-code";
}

function firstInlineCode(line) {
  const m = /`([^`]+)`/.exec(line);
  return m ? m[1].trim() : "";
}

const shellQuote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

const gitHook = (kind, lines, lang) => ["#!/bin/sh", t(lang, "hook.gitComment", { kind }), ...lines].join("\n");

const claudeSettings = (event, entry) => JSON.stringify({ hooks: { [event]: [entry] } }, null, 2);

/**
 * 依 hook 種類產生可複製的範例。fix 是可以直接存檔或貼上的內容（JSON 不能夾註解），說明放 fixNote。
 * 指令或比對字串取自該行第一段反引號；禁令的反引號內容只拿來比對，絕不當指令執行。
 * @returns {{ fix: string, fixNote?: string }}
 */
function hookFix(kind, code, lang) {
  if (kind === "commit-msg") {
    const word = code || t(lang, "hook.wordPlaceholder");
    return {
      fix: gitHook(kind, [
        `if grep -qiF -- ${shellQuote(word)} "$1"; then`,
        `  echo ${shellQuote(t(lang, "hook.commitMsgError", { word }))} >&2`,
        "  exit 1",
        "fi",
      ], lang),
    };
  }
  if (kind === "pre-commit" || kind === "pre-push") {
    return { fix: gitHook(kind, [`${code || t(lang, "hook.checkPlaceholder")} || exit 1`], lang) };
  }
  if (kind === "block") {
    // 沒有空白的（例如分支名 `main`）不像指令，拿來比對會誤擋，不給範例
    if (!/\s/.test(code)) {
      return { fix: "", fixNote: t(lang, "hook.blockNoPattern") };
    }
    const command = `grep -qF -- ${shellQuote(code)} && { echo ${shellQuote(t(lang, "hook.blocked", { code }))} >&2; exit 2; }; exit 0`;
    return {
      fix: claudeSettings("PreToolUse", { matcher: "Bash", hooks: [{ type: "command", command }] }),
      fixNote: t(lang, "hook.blockNote"),
    };
  }
  const command = `{ ${code || t(lang, "hook.checkPlaceholder")}; } >&2 || exit 2`;
  return {
    fix: claudeSettings("Stop", { hooks: [{ type: "command", command }] }),
    fixNote: t(lang, "hook.stopNote"),
  };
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
    if (!DIRECTIVE_RE.test(maskQuoted(content)) || CHECKBOX_RE.test(content)) continue;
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
    if (!REASON_RE.test(block) && !hasParenReason(block)) result.push(hit(row));
  }
  return result;
}

function hasParenReason(block) {
  const cleaned = maskQuoted(block.replace(MD_LINK_RE, ""));
  return [...cleaned.matchAll(PAREN_RE)].some((m) => m[1].replace(/\s/g, "").length >= PAREN_REASON_MIN);
}

const SECTION_LEVEL = 2;

/** 以 ## 為段落單位（# 通常是整份的大標題）；整份沒有 ## 才退回最淺的層級 */
function sectionLevel(headings) {
  const levels = headings.map((row) => HEADING_RE.exec(row.text)[1].length);
  return levels.includes(SECTION_LEVEL) ? SECTION_LEVEL : Math.min(...levels);
}

/**
 * 每段載入成本：段落到下一個同層或更淺的標題為止，程式碼區塊內的 # 不算標題，程式碼行算進段落。
 * 依 tokens 由大到小；最大段 ≥ 150 tokens 標 heavy。
 */
function findSections(rows, totalTokens) {
  const headings = rows.filter((row) => !row.nonProse && HEADING_RE.test(row.text));
  if (!headings.length) return [];
  const level = sectionLevel(headings);
  const sections = [];
  let current = null;
  for (const row of rows) {
    const heading = !row.nonProse && HEADING_RE.exec(row.text);
    if (heading && heading[1].length <= level) {
      current = heading[1].length === level ? { line: row.line, title: row.text.trim(), body: [] } : null;
      if (current) sections.push(current);
    } else if (current) {
      current.body.push(row.text);
    }
  }
  const sized = sections
    .map((sec) => {
      const tokens = estimateTokens([sec.title, ...sec.body].join("\n"));
      return { line: sec.line, title: sec.title, tokens, share: totalTokens ? tokens / totalTokens : 0, lines: sec.body.filter((t) => t.trim()).length };
    })
    .sort((a, b) => b.tokens - a.tokens || a.line - b.line);
  return sized.map((sec, i) => ({ ...sec, heavy: i === 0 && sec.tokens >= HEAVY_MIN_TOKENS }));
}

export const normalize = (text) => text.replace(LIST_ITEM_RE, "").replace(/\s+/g, " ").trim().toLowerCase();

/** 正規化後相同、而且有實際文字（不是只有符號或數字）的行 */
function findDuplicates(rows, lang) {
  const seen = new Map();
  for (const row of rows) {
    if (BOLD_LABEL_RE.test(row.text.trim())) continue;
    const key = normalize(row.text);
    if (!/[\p{L}]{2,}/u.test(key.replace(/\d+/g, ""))) continue;
    seen.set(key, [...(seen.get(key) || []), row]);
  }
  return [...seen.values()]
    .filter((group) => group.length > 1)
    .map((group) => {
      const lines = group.map((r) => r.line);
      return { text: group[0].text.trim(), lines, fix: t(lang, "dup.fix", { keep: lines[0], drop: lines.slice(1).join(t(lang, "list.sep")) }) };
    });
}

/**
 * @param {string} text 規則檔全文
 * @param {string} [lang] 建議文字的語言，預設繁體中文
 */
export function runCheckup(text, lang = DEFAULT_LANG) {
  const texts = text.split(/\r?\n/);
  const nonProse = markNonProse(texts);
  const all = texts.map((t, index) => ({ line: index + 1, index, text: t, nonProse: nonProse[index] }));
  const prose = all.filter((row) => !row.nonProse);
  const nonEmpty = all.filter((row) => row.text.trim());
  const tokens = estimateTokens(text);
  const findings = {
    vague: findVague(prose, lang),
    emphasis: findEmphasis(prose),
    hook: findHookCandidates(prose, lang),
    noReason: findNoReason(prose),
    sections: findSections(all, tokens),
    duplicates: findDuplicates(prose.filter((row) => row.text.trim()), lang),
  };
  return {
    empty: nonEmpty.length === 0,
    stats: {
      lines: nonEmpty.length,
      chars: text.length,
      tokens,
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
    ...f.duplicates.flatMap((x) => x.lines),
  ];
  return new Set(lines).size;
}

/** 網頁算好的線索，請 AI 優先看 */
function staticClues(result, lang) {
  const pct = (share) => `${Math.round(share * 100)}%`;
  const sections = result.sections
    .slice(0, PROMPT_TOP_SECTIONS)
    .map((sec) => t(lang, "clue.section", { line: sec.line, title: sec.title, tokens: sec.tokens, pct: pct(sec.share) }));
  const lineList = (hits) => (hits.length ? hits.map((x) => `L${x.line}`).join(t(lang, "list.sep")) : t(lang, "clue.none"));
  return [
    t(lang, "clue.head"),
    t(lang, "clue.tokens", { tokens: result.stats.tokens }),
    ...(sections.length ? [t(lang, "clue.sections"), ...sections] : []),
    t(lang, "clue.hook", { lines: lineList(result.hook) }),
    t(lang, "clue.vague", { lines: lineList(result.vague) }),
  ];
}

/**
 * 產生「深度健檢」prompt：使用者貼回自己的 AI，由它做語意判斷。
 * 兩階段：先給診斷與提案，使用者確認後才輸出改好的完整檔。
 * @param {string} text 規則檔全文
 * @param {string} [lang] prompt 的語言，預設繁體中文
 * @returns {string}
 */
export function buildDeepPrompt(text, lang = DEFAULT_LANG) {
  return [
    ...tLines(lang, "prompt.intro"),
    "",
    ...staticClues(runCheckup(text, lang), lang),
    "",
    ...tLines(lang, "prompt.steps"),
    "",
    t(lang, "prompt.begin"),
    text,
    t(lang, "prompt.end"),
  ].join("\n");
}
