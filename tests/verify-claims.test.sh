#!/usr/bin/env bash
# verify-claims.test.sh — scripts/verify-claims.sh（Stop hook：說測試通過卻沒跑就擋一次）
# 規格：.claude/PRPs/verify-claims.md 的驗收情境 A1–A15。
set -uo pipefail
export PATH="/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOOK="$ROOT/scripts/verify-claims.sh"
TMP="$(mktemp -d /tmp/aw-verify-test.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT
export TMPDIR="$TMP/tmpdir"
mkdir -p "$TMPDIR" "$TMP/proj"
unset AGREEMENTS_HOOKS_DISABLE AGREEMENTS_LANG

pass=0
fail=0
ok()  { echo "  ✓ $1"; pass=$((pass + 1)); }
bad() { echo "  ✗ $1" >&2; fail=$((fail + 1)); }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

if ! command -v python3 >/dev/null 2>&1; then
  echo "▸ 略過 verify-claims 測試（環境沒有 python3）"
  exit 0
fi

# post_json <session> <prompt> <command>：PostToolUse 的 stdin
post_json() {
  python3 -c 'import json,sys; print(json.dumps({"hook_event_name":"PostToolUse","session_id":sys.argv[1],"prompt_id":sys.argv[2],"cwd":sys.argv[4],"tool_name":"Bash","tool_input":{"command":sys.argv[3]},"tool_response":{"stdout":"","stderr":""}}))' "$1" "$2" "$3" "${CWD:-$TMP/proj}"
}
# stop_json <session> <prompt> <message> [active]：Stop 的 stdin；prompt 給 - 表示沒有 prompt_id
stop_json() {
  python3 -c '
import json,sys
d={"hook_event_name":"Stop","session_id":sys.argv[1],"cwd":sys.argv[5],"stop_hook_active":sys.argv[4]=="true","last_assistant_message":sys.argv[3]}
if sys.argv[2]!="-": d["prompt_id"]=sys.argv[2]
print(json.dumps(d,ensure_ascii=False))' "$1" "$2" "$3" "${4:-false}" "${CWD:-$TMP/proj}"
}
record() { post_json "$@" | bash "$HOOK" --record >/dev/null 2>&1; }
check_out() { stop_json "$@" | bash "$HOOK" --check 2>/dev/null; }
blocked() { check_out "$@" | grep -q '"decision": *"block"'; }
allowed() { local o; o="$(check_out "$@")"; ! printf '%s' "$o" | grep -q '"decision"'; }

# 每次產生不重複的 session id（在 $(…) 子 shell 裡呼叫，所以不能靠計數器）
sid() { echo "sess-$$-$RANDOM-$RANDOM"; }

echo "▸ A1–A6 基本判斷"
s="$(sid)"
check "A1 這一輪沒跑指令、說測試都通過了 → 擋下" 'blocked "$s" p1 "改好了，測試都通過了。"'
check "A1 reason 說明這一輪沒有執行" 'check_out "$s" p1 "改好了，測試都通過了。" | grep -q "這一輪沒有執行"'
s="$(sid)"; record "$s" p1 "npm test"
check "A2 這一輪跑過 npm test → 放行" 'allowed "$s" p1 "測試都通過了"'
check "A3 上一輪跑過、這一輪沒跑 → 擋下" 'blocked "$s" p2 "測試通過"'
s="$(sid)"
check "A4 stop_hook_active=true → 放行" 'allowed "$s" p1 "測試都通過了" true'
check "A5 說沒跑測試 → 放行" 'allowed "$s" p1 "這次沒有跑測試，改動只有文件。"'
check "A5 一般回覆 → 放行" 'allowed "$s" p1 "已經把函式改名，請看 diff。"'
check "A6 英文 All tests passed、沒跑 → 擋下" 'blocked "$s" p1 "Done. All tests passed."'
record "$s" p1 "pytest -q"
check "A6 英文跑過 pytest → 放行" 'allowed "$s" p1 "Done. All tests passed."'
check "A6 英文 didn'\''t run 否定 → 放行" 'allowed "$(sid)" p1 "I didn'\''t run the tests, so I can'\''t say they passed."'

echo "▸ A3b 失敗的測試不算跑過"
s="$(sid)"
python3 -c 'import json; print(json.dumps({"hook_event_name":"PostToolUseFailure","session_id":"'"$s"'","prompt_id":"p1","tool_name":"Bash","tool_input":{"command":"npm test"},"error":"Exit code 1"}))' | bash "$HOOK" --record >/dev/null 2>&1
check "A3b 只有失敗的測試、仍說通過 → 擋下" 'blocked "$s" p1 "測試都通過了"'

echo "▸ A7 停用開關與團隊鎖定"
s="$(sid)"
check "A7 AGREEMENTS_HOOKS_DISABLE=1 → 放行" 'stop_json "$s" p1 "測試都通過了" | AGREEMENTS_HOOKS_DISABLE=1 bash "$HOOK" --check 2>/dev/null | { ! grep -q decision; }'
mkdir -p "$TMP/team" && (cd "$TMP/team" && git init -q) && printf '{"prohibit_disable_hooks": true}\n' > "$TMP/team/.agreements.json"
check "A7 策略檔禁止停用時仍擋" 'CWD="$TMP/team" stop_json "$s" p1 "測試都通過了" | AGREEMENTS_HOOKS_DISABLE=1 bash "$HOOK" --check 2>/dev/null | grep -q "\"decision\": *\"block\""'
printf '{"lang": "en"}\n' > "$TMP/team/.agreements.json"
check "策略檔 lang=en → 英文 reason" 'CWD="$TMP/team" stop_json "$s" p1 "All tests passed" | bash "$HOOK" --check 2>/dev/null | grep -q "did not run any test"'
check "AGREEMENTS_LANG=en → 英文 reason" 'stop_json "$s" p1 "All tests passed" | AGREEMENTS_LANG=en bash "$HOOK" --check 2>/dev/null | grep -q "did not run any test"'

echo "▸ A8、A12、A15 異常輸入與狀態檔（fail open）"
a8_out="$(printf 'not json' | bash "$HOOK" --check 2>/dev/null)"; a8_rc=$?
check "A8 輸入不是 JSON → --check exit 0、沒有輸出" '[ "$a8_rc" -eq 0 ] && [ -z "$a8_out" ]'
check "A8 輸入不是 JSON → --record exit 0" 'printf "not json" | bash "$HOOK" --record >/dev/null 2>&1'
check "A8 session_id 含 ../ → 放行" 'allowed "../evil" p1 "測試都通過了"'
record "../evil" p1 "npm test"
check "A8 session_id 含 ../ → 不寫檔" '[ -z "$(find "$TMPDIR" -name "evil*" 2>/dev/null)" ] && [ ! -e "$TMP/evil" ]'
check "A12 沒有 prompt_id → 放行" 'allowed "$(sid)" - "測試都通過了"'
check "A12 prompt_id 含換行 → 放行" 'allowed "$(sid)" "p1
p2" "測試都通過了"'
check "A12 prompt_id 超過 128 字 → 放行" 'allowed "$(sid)" "$(printf "x%.0s" $(seq 1 130))" "測試都通過了"'
check "A12b 全新 session、沒有狀態檔 → 擋下" 'blocked "$(sid)" p1 "測試都通過了"'
rm -rf "$TMPDIR"/agreements-verify-*; mkdir -p "$TMP/elsewhere"; ln -s "$TMP/elsewhere" "$TMPDIR/agreements-verify-$(id -u)"
s="$(sid)"; record "$s" p1 "npm test"
check "A15 狀態目錄是 symlink → 不寫檔" '[ -z "$(ls -A "$TMP/elsewhere")" ]'
check "A15 狀態目錄是 symlink → 放行" 'allowed "$s" p1 "測試都通過了"'
rm -f "$TMPDIR/agreements-verify-$(id -u)"

echo "▸ A9 沒有 python3"
a9_in="$(stop_json "$(sid)" p1 "測試都通過了")"
a9_out="$(printf '%s' "$a9_in" | PATH=/nonexistent /bin/bash "$HOOK" --check 2>&1)"; a9_rc=$?
check "A9 PATH 沒有 python3 → exit 0" '[ "$a9_rc" -eq 0 ]'
check "A9 PATH 沒有 python3 → 沒有輸出" '[ -z "$a9_out" ]'

echo "▸ A10、A10b 驗證指令判斷"
for c in 'echo npm test' 'cat tests/a.test.sh' 'grep "npm test" README.md' 'git log --grep pytest' 'ls tests/'; do
  s="$(sid)"; record "$s" p1 "$c"
  check "A10 只跑「${c}」→ 擋下" 'blocked "$s" p1 "測試通過"'
done
for c in 'CI=1 pytest' 'cd app && npm test' 'scripts/check-i18n.sh' 'bash tests/verify-claims.test.sh' 'npx vitest run' 'gh pr checks 1' 'pnpm run lint' 'python3 -m pytest -q' 'go test ./...' 'timeout 60 cargo test' 'make test 2>&1 | tail -5' 'bash scripts/sanitize-check.sh'; do
  s="$(sid)"; record "$s" p1 "$c"
  check "A10b 跑「${c}」→ 放行" 'allowed "$s" p1 "測試通過"'
done

echo "▸ A13、A14 不誤擋"
s="$(sid)"
check "A13 程式碼區塊裡的 All tests passed → 放行" 'allowed "$s" p1 "CI 的 log 長這樣：
\`\`\`
All tests passed
\`\`\`
我還沒在本機跑。"'
check "A13 反引號、引號裡的 → 放行" 'allowed "$s" p1 "文件裡寫著「測試通過」和 \"all tests passed\"，要不要改措辭？"'
check "A13 單引號撇號不吃掉聲稱（didn'\''t…passed）" 'blocked "$s" p1 "It didn'\''t take long. All tests passed."'
check "A14 I verified line 10 → 放行" 'allowed "$s" p1 "I verified line 10 matches the spec."'
check "A14 信箱已驗證 → 放行" 'allowed "$s" p1 "使用者的信箱已驗證，登入流程正常顯示。"'
check "其他聲稱：全綠 → 擋下" 'blocked "$s" p1 "CI 全綠，可以合併。"'
check "~~~ 圍起來的 log → 放行" 'allowed "$s" p1 "log：
~~~
All tests passed
~~~
還沒在本機跑。"'

echo "▸ 審查 HIGH：否定結果與疑問句不算聲稱"
s="$(sid)"
for m in "因為少 import，所以測試沒通過。" "CI 還沒綠，等它跑完。" "測試未通過，錯在第 3 行。" "測試通過了嗎？" "Do the tests pass?" "The tests failed on line 3." "Tests didn't pass because of a missing import." "建置失敗，缺少套件。"; do
  check "「${m}」→ 放行" 'allowed "$s" p1 "$m"'
done

s="$(sid)"
for m in "測試都通過了，0 失敗。" "測試全部通過，沒有失敗。" "All tests passed, 0 failed." "All tests passed with no failures."; do
  check "「${m}」（0 失敗仍是聲稱）→ 擋下" 'blocked "$s" p1 "$m"'
done

echo "▸ 審查 MEDIUM：引號內的分隔符、monorepo 旗標與執行器包裝"
for c in 'git commit -m "fix; pytest -q"' "echo 'a && npm test'" 'printf "x | go test ./..."'; do
  s="$(sid)"; record "$s" p1 "$c"
  check "A10 只跑「${c}」→ 擋下" 'blocked "$s" p1 "測試通過"'
done
for c in 'pnpm --filter web test' 'npm --prefix web test' 'yarn --cwd web test' 'make -C sub test' 'uv run pytest' 'poetry run pytest -q' 'bundle exec rspec' 'pnpm -r run lint'; do
  s="$(sid)"; record "$s" p1 "$c"
  check "A10b 跑「${c}」→ 放行" 'allowed "$s" p1 "測試通過"'
done

echo "▸ 審查 MEDIUM：狀態目錄並發建立"
check "mkdir 遇到 FileExistsError 仍照常記錄" 'TMPDIR="$TMP/race" python3 - "$ROOT/scripts/verify-claims.py" <<'"'"'PY'"'"'
import importlib.util, os, sys
os.makedirs(os.environ["TMPDIR"], exist_ok=True)
spec = importlib.util.spec_from_file_location("vc", sys.argv[1]); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
real = os.mkdir
def racing(path, mode=0o777):
    real(path, mode)            # 另一個 hook 剛好先建好
    raise FileExistsError(path)
m.os.mkdir = racing
m.record({"hook_event_name": "PostToolUse", "session_id": "race1", "prompt_id": "p1", "tool_input": {"command": "npm test"}})
m.os.mkdir = real
sys.exit(0 if m.recorded_prompt("race1") == "p1" else 1)
PY'

echo "▸ hooks.json 註冊"
check "hooks.json 有 PostToolUse(Bash) 呼叫 --record" 'python3 -c "import json,sys; d=json.load(open(\"$ROOT/hooks/hooks.json\")); h=d[\"hooks\"]; ok=any(\"verify-claims.sh\\\" --record\" in x[\"command\"] for e in h.get(\"PostToolUse\",[]) if e.get(\"matcher\")==\"Bash\" for x in e[\"hooks\"]); sys.exit(0 if ok else 1)"'
check "hooks.json 有 Stop 呼叫 --check" 'python3 -c "import json,sys; d=json.load(open(\"$ROOT/hooks/hooks.json\")); ok=any(\"verify-claims.sh\\\" --check\" in x[\"command\"] for e in d[\"hooks\"].get(\"Stop\",[]) for x in e[\"hooks\"]); sys.exit(0 if ok else 1)"'
check "hooks.json 沒有掛 PostToolUseFailure" 'python3 -c "import json,sys; d=json.load(open(\"$ROOT/hooks/hooks.json\")); sys.exit(1 if \"PostToolUseFailure\" in d[\"hooks\"] else 0)"'

echo
echo "$pass 通過，$fail 失敗"
[ "$fail" -eq 0 ]
