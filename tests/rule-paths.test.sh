#!/usr/bin/env bash
# rule-paths.test.sh — 守則 frontmatter paths 的載入範圍回歸測試。
# 用 tests/lib/glob-match.mjs（常見 glob 語意：** 跨目錄、* 不跨 /、{a,b} 多選一）比對；
# 實際載入以各 Agent 的實作為準，這裡守的是「不要再寫出過寬或漏掉的 glob」。
set -uo pipefail
export PATH="/usr/bin:/bin:$PATH"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "▸ 略過 rule-paths 測試（環境沒有 node）"
  exit 0
fi

node --input-type=module - "$ROOT" <<'JS'
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const root = process.argv[2];
const { compileGlob, normalizePath, firstMatchingGlob } = await import(pathToFileURL(join(root, "tests/lib/glob-match.mjs")).href);

let pass = 0;
let fail = 0;
const check = (name, ok) => {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.error(`  ✗ ${name}`); }
};

/**
 * 讀守則檔 frontmatter 的 paths（或 globs）清單：「- "glob"」或「- glob」，一行一個。
 * 清單中的空行與 # 註解略過，遇到下一個沒縮排的欄位才結束；接受 CRLF。
 */
function parsePaths(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "---") return [];
  const end = lines.indexOf("---", 1);
  const body = lines.slice(1, end === -1 ? lines.length : end);
  const start = body.findIndex((l) => /^(paths|globs):\s*$/.test(l));
  if (start === -1) return [];
  const paths = [];
  for (const line of body.slice(start + 1)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const m = /^\s+-\s*(.*)$/.exec(line);
    if (!m) break;
    paths.push(m[1].trim().replace(/^(["'])(.*)\1$/, "$2"));
  }
  return paths;
}

const rulePaths = (rel) => parsePaths(readFileSync(join(root, rel), "utf8"));

console.log("▸ glob 比對");
const globCases = [
  ["**/*.tsx", "app/components/Button.tsx", true],
  ["**/*.tsx", "Button.tsx", true],
  ["**/*.tsx", "Button.ts", false],
  ["**/api/**", "api/users.ts", true],
  ["**/api/**", "src/api/v1/users.ts", true],
  ["**/api/**", "src/apis/users.ts", false],
  ["**/*.{php,js,ts}", "app/Http/UserController.php", true],
  ["**/*.{php,js,ts}", "app/main.py", false],
  ["**/Dockerfile*", "deploy/Dockerfile.dev", true],
  ["**/*.test.*", "src/a.test.ts", true],
  ["**/*.test.*", "src/atest.ts", false],
  ["src/?.go", "src/a.go", true],
  ["src/?.go", "src/ab.go", false],
  ["*.md", "docs/a.md", false],
];
for (const [glob, path, expected] of globCases) {
  check(`${glob} ${expected ? "命中" : "不命中"} ${path}`, compileGlob(glob).test(path) === expected);
}
check("路徑正規化：去掉開頭的 ./", normalizePath("./src/main.go") === "src/main.go");
check("路徑正規化：反斜線轉 /", normalizePath(".\\src\\main.go") === "src/main.go");
check("firstMatchingGlob 回傳第一個命中的 glob", firstMatchingGlob("./a/b.vue", ["**/*.ts", "**/*.vue"]) === "**/*.vue");

console.log("▸ frontmatter 解析");
check("CRLF、清單中的空行與註解不會截斷", JSON.stringify(parsePaths('---\r\nlabel: "a"\r\npaths:\r\n  - "**/*.ts"\r\n\r\n  # 註解\r\n  - src/**\r\ntier: optional\r\n---\r\n')) === JSON.stringify(["**/*.ts", "src/**"]));
check("也讀 globs:，單引號去掉", JSON.stringify(parsePaths("---\nglobs:\n  - '**/*.vue'\n---\n")) === JSON.stringify(["**/*.vue"]));
check("沒有 frontmatter 或沒有 paths 回傳空清單", parsePaths("# 標題\n").length === 0 && parsePaths("---\nlabel: x\n---\n").length === 0);
check("清單後面的欄位不算進去", JSON.stringify(parsePaths("---\npaths:\n  - a/**\nlabel: x\n  - b/**\n---\n")) === JSON.stringify(["a/**"]));

console.log("▸ 所有守則的 paths");
const ruleFiles = readdirSync(join(root, "rules"), { recursive: true }).filter((f) => f.endsWith(".md") && !f.endsWith("README.md"));
const withPaths = ruleFiles.map((f) => ({ f, paths: rulePaths(join("rules", f)) })).filter((x) => x.paths.length);
check("有 paths 的守則數量大於零", withPaths.length > 0);
const broken = withPaths.flatMap(({ f, paths }) => paths.filter((g) => { try { return !(compileGlob(g) instanceof RegExp); } catch { return true; } }).map((g) => `${f}: ${g}`));
check(`${withPaths.length} 份守則的 paths 都能編譯成 glob`, broken.length === 0);
if (broken.length) console.error("  無法編譯：", broken.slice(0, 5));

// ai/pitfalls 曾用 **/*ai*、**/*rag*，main.go、storage.ts 這類一般檔案都會載入；放在 ai/ 目錄下的檔案反而沒命中
console.log("▸ ai/pitfalls 載入範圍");
const aiPaths = rulePaths("rules/ai/pitfalls.md");
check("讀到 ai/pitfalls 的 paths", aiPaths.length > 0);
check("每個 glob 都能編譯", aiPaths.every((g) => compileGlob(g) instanceof RegExp));
const aiHits = ["src/ai/client.py", "src/rag/retriever.py", "src/prompts/system.md", "src/chat/ai_service.ts",
  "app/Services/AiService.php", "src/Services/OpenAIClient.php", "src/LLMClient.ts", "src/rag_pipeline.py",
  "services/vector_store.py", "src/anthropic_client.ts"];
const aiMisses = ["src/main.go", "src/components/Detail.tsx", "app/Services/MailService.php", "docker/container.yml",
  "src/utils/storage.ts", "src/fragment.js", "src/drag-drop.ts", "src/train.py", "lib/chain.rb", "src/air/quality.py"];
for (const p of aiHits) check(`載入 ${p}`, firstMatchingGlob(p, aiPaths) !== null);
for (const p of aiMisses) check(`不載入 ${p}`, firstMatchingGlob(p, aiPaths) === null);

console.log("──");
console.log(`通過 ${pass}｜失敗 ${fail}`);
process.exit(fail ? 1 : 0);
JS
