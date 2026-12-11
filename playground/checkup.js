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
  { re: /盡量|儘量|盡可能|儘可能|try to/i, text: "寫成一定要做的條件，或寫出什麼情況可以不做" },
  { re: /適當|視情況|as needed|appropriate|properly/i, text: "寫出判斷條件：什麼情況要做、什麼情況不用" },
  { re: /多加注意|注意安全|be careful/i, text: "寫出具體動作，例如「SQL 一律用參數化查詢」" },
  { re: /乾淨|易讀|好的程式碼|clean code|readable/i, text: "換成檢查得到的標準（命名規則、函式長度上限），能交給 lint 的就交給 lint" },
  { re: /best practices?/i, text: "寫出你指的是哪幾條做法" },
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

function findVague(rows) {
  return rows
    .map((row) => {
      const masked = maskQuoted(row.text);
      const matched = [
        ...VAGUE_ZH.filter((word) => masked.includes(word)),
        ...[...masked.matchAll(VAGUE_EN_RE_ALL)].map((m) => m[0]),
      ];
      return { ...hit(row), matched, direction: vagueDirection(matched) };
    })
    .filter((x) => x.matched.length > 0);
}

function vagueDirection(matched) {
  const texts = VAGUE_DIRECTIONS.filter((d) => matched.some((w) => d.re.test(w))).map((d) => d.text);
  return [...new Set(texts)].join("；");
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
      // 「不要替使用者 commit」這類協作規則不是 hook：要有反引號裡的對象，或明講 commit 訊息
      const prohibitGit =
        HOOK_PROHIBIT_RE.test(masked) && (HOOK_GIT_RE.test(masked) || GIT_CMD_RE.test(row.text)) && (INLINE_CODE_RE.test(row.text) || COMMIT_MSG_RE.test(masked));
      return prohibitGit || (trigger && (INLINE_CODE_RE.test(row.text) || HOOK_ACTION_RE.test(masked)));
    })
    .map((row) => {
      const kind = hookKind(row.text);
      return { ...hit(row), kind, ...hookFix(kind, firstInlineCode(row.text)) };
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

const gitHook = (kind, lines) =>
  ["#!/bin/sh", `# 存成 .git/hooks/${kind}，再執行 chmod +x .git/hooks/${kind}`, ...lines].join("\n");

const claudeSettings = (event, entry) => JSON.stringify({ hooks: { [event]: [entry] } }, null, 2);

/**
 * 依 hook 種類產生可複製的範例。fix 是可以直接存檔或貼上的內容（JSON 不能夾註解），說明放 fixNote。
 * 指令或比對字串取自該行第一段反引號；禁令的反引號內容只拿來比對，絕不當指令執行。
 * @returns {{ fix: string, fixNote?: string }}
 */
function hookFix(kind, code) {
  if (kind === "commit-msg") {
    const word = code || "要擋的字";
    return {
      fix: gitHook(kind, [
        `if grep -qiF -- ${shellQuote(word)} "$1"; then`,
        `  echo ${shellQuote(`commit 訊息不能含 ${word}`)} >&2`,
        "  exit 1",
        "fi",
      ]),
    };
  }
  if (kind === "pre-commit" || kind === "pre-push") {
    return { fix: gitHook(kind, [`${code || "你的檢查指令"} || exit 1`]) };
  }
  if (kind === "block") {
    // 沒有空白的（例如分支名 `main`）不像指令，拿來比對會誤擋，不給範例
    if (!/\s/.test(code)) {
      return { fix: "", fixNote: "這是禁令，可以用 Claude Code 的 PreToolUse hook 在 AI 執行指令前比對、擋下；要比對什麼字串，依你的情況決定。" };
    }
    const command = `grep -qF -- ${shellQuote(code)} && { echo ${shellQuote(`已擋下：${code}`)} >&2; exit 2; }; exit 0`;
    return {
      fix: claudeSettings("PreToolUse", { matcher: "Bash", hooks: [{ type: "command", command }] }),
      fixNote: "加進 .claude/settings.json 的 hooks。AI 每次要執行指令前會跑，指令裡含這段字就擋下（exit 2）。只擋 AI，不擋你自己在終端機打的指令。這是純字串比對，指令裡只是提到（例如 echo 或 commit 訊息）也會擋。",
    };
  }
  const command = `{ ${code || "你的檢查指令"}; } >&2 || exit 2`;
  return {
    fix: claudeSettings("Stop", { hooks: [{ type: "command", command }] }),
    fixNote: "加進 .claude/settings.json 的 hooks。AI 每次要結束回合前會跑；失敗時（exit 2）錯誤訊息會交回給 AI 繼續修，一直修不好時可以手動中斷。",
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
    .map((group) => {
      const lines = group.map((r) => r.line);
      return { text: group[0].text.trim(), lines, fix: `保留第 ${lines[0]} 行，刪掉第 ${lines.slice(1).join("、")} 行` };
    });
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
  const tokens = estimateTokens(text);
  const findings = {
    vague: findVague(prose),
    emphasis: findEmphasis(prose),
    hook: findHookCandidates(prose),
    noReason: findNoReason(prose),
    sections: findSections(all, tokens),
    duplicates: findDuplicates(prose.filter((row) => row.text.trim())),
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
function staticClues(result) {
  const pct = (share) => `${Math.round(share * 100)}%`;
  const sections = result.sections
    .slice(0, PROMPT_TOP_SECTIONS)
    .map((sec) => `  - L${sec.line} ${sec.title}：約 ${sec.tokens} tokens（${pct(sec.share)}）`);
  const lineList = (hits) => (hits.length ? hits.map((x) => `L${x.line}`).join("、") : "無");
  return [
    "網頁靜態檢查的線索（請優先看，但以你的判斷為準）：",
    `- 全檔約 ${result.stats.tokens} tokens，每次開工都會讀進去。`,
    ...(sections.length ? ["- 段落載入成本排行：", ...sections] : []),
    `- 可能可以改成 hook 的行：${lineList(result.hook)}`,
    `- 太籠統的行：${lineList(result.vague)}`,
  ];
}

/**
 * 產生「深度健檢」prompt：使用者貼回自己的 AI，由它做語意判斷。
 * 兩階段：先給診斷與提案，使用者確認後才輸出改好的完整檔。
 * @param {string} text 規則檔全文
 * @returns {string}
 */
export function buildDeepPrompt(text) {
  return [
    "請幫我健檢下面這份 AI 規則檔（CLAUDE.md／AGENTS.md 這類每次開工都會載入的檔案）。",
    "",
    "分兩階段進行：",
    "第一階段（這次回覆）：只給診斷與修改提案，不要輸出整份檔案。",
    "第二階段：等我確認提案之後，再輸出修改後的完整規則檔；我沒確認的地方保留原文，並在旁邊標 <!-- 待確認 -->。",
    "",
    ...staticClues(runCheckup(text)),
    "",
    "第一階段請依序給：",
    "1. 前後矛盾或可能過時的描述：指出行號、引用原文，問我哪個才對，不要自己猜。",
    "2. 每個段落的去留：判斷是「常駐」（每次開工都需要）、「按需載入」（只在改到特定檔案時需要，附建議的路徑範圍），還是流程、適合做成 skill。",
    "   專案指令、架構、資料表這類「地圖型事實」不要隨便建議刪除，改成評估該常駐還是按需載入。",
    "3. 一次都不能漏的事（例如 commit 前跑測試、commit 訊息不能含某些字），建議改成 hook，說明掛在哪個時機（pre-commit、commit-msg、pre-push 或 Claude Code hook），附可直接用的範例。",
    "4. 已經由 CI 測試、lint 或工具設定擋住的規則，指出來；常駐規則只留防繞過的紅線。",
    "5. 逐條判斷，每一條都問：「拿掉這一行，你會不會做錯？」結論只能是以下四種之一：",
    "   - 保留：拿掉你就可能做錯。",
    "   - 改寫：方向對但太籠統，附上具體、可檢查的寫法。",
    "   - 建議刪除：說明為什麼拿掉也不會做錯。",
    "   - 待你確認：你沒有把握的，標這個，不要替我決定刪除。",
    "   沒有寫理由的規則，提醒我補上理由或當初踩過的坑。",
    "   用表格輸出：行號、原文、結論、理由。最後一句總結：幾條保留、幾條改寫、幾條建議刪除、幾條待確認。",
    "",
    "----- 規則檔開始 -----",
    text,
    "----- 規則檔結束 -----",
  ].join("\n");
}
