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
const { compileGlob, firstMatchingGlob } = await import(pathToFileURL(join(root, "tests/lib/glob-match.mjs")).href);

let pass = 0;
let fail = 0;
const check = (name, ok) => {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.error(`  ✗ ${name}`); }
};

/** 讀守則檔 frontmatter 的 paths 清單（- "glob" 或 - glob） */
function rulePaths(rel) {
  const text = readFileSync(join(root, rel), "utf8");
  const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
  const block = /^paths:\s*\n((?:\s+-\s+.*\n?)*)/m.exec(front)?.[1] ?? "";
  return block.split("\n").map((l) => l.replace(/^\s+-\s+/, "").trim().replace(/^["']|["']$/g, "")).filter(Boolean);
}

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
