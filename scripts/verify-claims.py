#!/usr/bin/env python3
"""verify-claims.py — 判斷「回覆聲稱測試通過」與「這一輪有沒有成功執行驗證指令」。

由 scripts/verify-claims.sh 呼叫，stdin 是 Claude Code hook 的 JSON：
  --record          PostToolUse（Bash）：指令含驗證指令時，把這一輪的 prompt_id 寫進狀態檔
  --check --lang X  Stop：聲稱通過、這一輪沒有紀錄時輸出 {"decision": "block", ...}

任何異常（輸入壞掉、狀態檔被動手腳、讀檔錯誤）都放行；但「狀態檔不存在」是正常狀態，照常判斷。
規格：.claude/PRPs/verify-claims.md
"""
import json
import os
import re
import shlex
import stat
import sys
import time
from typing import Any, Dict, List, Optional, Tuple

SESSION_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
MAX_PROMPT_ID = 128
STALE_SECONDS = 7 * 24 * 3600

REASONS = {
    "zh-TW": "你的回覆說測試通過、建置成功或 CI 全綠，但這一輪沒有執行任何測試或檢查指令。"
             "請實際執行並貼出關鍵輸出；如果證據來自先前回合或 CI，請在回覆中寫明來源。",
    "en": "Your reply says the tests passed, the build succeeded, or CI is green, but you did not run any test "
          "or check command in this turn. Run it and paste the key output; if the evidence comes "
          "from an earlier turn or CI, say where it came from in your reply.",
}

# ── 聲稱判斷 ────────────────────────────────────────────
# 先遮掉程式碼與引用：fenced code、反引號、「」『』、雙引號。ASCII 單引號不遮（didn't、it's）。
MASKS = [
    re.compile(r"(```|~~~).*?(\1|$)", re.S),
    re.compile(r"`[^`\n]*`"),
    re.compile(r"「[^」]*」"),
    re.compile(r"『[^』]*』"),
    re.compile(r"\"[^\"\n]*\""),
    re.compile(r"“[^”]*”"),
]
CLAIM_RES = [
    re.compile(r"(測試|檢查|單元測試|整套測試|CI)[^。！？\n]{0,8}?(都|全部|全數|皆)?(已)?(通過|過了|綠了)"),
    re.compile(r"(建置|編譯|build)[^。！？\n]{0,4}?成功", re.I),
    re.compile(r"全綠"),
    re.compile(r"\b(all\s+)?(the\s+)?(unit\s+|integration\s+)?tests?\s+(are\s+|were\s+|all\s+)*(now\s+)?(pass|passed|passing|green)\b", re.I),
    re.compile(r"\ball\s+(the\s+)?(tests|checks|specs)\s+(are\s+|were\s+)?(pass|passed|passing|green)\b", re.I),
    re.compile(r"\bbuild\s+(succeeded|passed|is\s+green)\b", re.I),
    re.compile(r"\bverified\s+(the\s+)?(tests?|build|fix|changes?)\b", re.I),
    re.compile(r"\b(CI|checks)\s+(is\s+|are\s+)?(green|passing|passed)\b", re.I),
]
NEGATION_RE = re.compile(
    r"(沒有?跑|沒有執行|未執行|尚未執行|還沒跑|沒辦法跑|無法執行|不能說|無法確認"
    r"|沒有?(通過|過|綠|成功)|還沒(有)?(通過|過|綠|成功)|未(能)?(通過|過|成功)|不(通過|成功)|失敗"
    r"|\b(not|didn'?t|don'?t|doesn'?t|haven'?t|hasn'?t|won'?t|failed\s+to)\s+(yet\s+)?(pass|passing|passed|succeed|green)\b"
    r"|\bfail(s|ed|ing|ure)?\b"
    r"|\bnot\s+(been\s+)?run\b|\bdidn'?t\s+run\b|\bhaven'?t\s+run\b|\bhasn'?t\s+been\s+run\b"
    r"|\bcan'?t\s+say\b|\bcannot\s+(say|confirm)\b|\bunable\s+to\s+run\b)",
    re.I,
)
# 「0 失敗」「沒有失敗」「no failures」是通過的佐證，不是否定：判斷否定詞前先拿掉
ZERO_FAILURE_RE = re.compile(
    r"(\b0\s*|零\s*|沒有\s*|無\s*|\bno\s+|\bwithout\s+(any\s+)?)(個\s*)?(失敗|錯誤|failures?|failed|fails|errors?)",
    re.I,
)
SENTENCE_SPLIT = re.compile(r"(?<=[。！？!?\n])|(?<=\.)\s+")


def mask(text: str) -> str:
    for pat in MASKS:
        text = pat.sub(" ", text)
    return text


def claims_pass(message: Any) -> bool:
    if not isinstance(message, str) or not message:
        return False
    for sentence in SENTENCE_SPLIT.split(mask(message)):
        stripped = sentence.strip()
        if not stripped or NEGATION_RE.search(ZERO_FAILURE_RE.sub(" ", stripped)):
            continue
        if stripped.endswith(("?", "？")) or re.search(r"(嗎|呢)\s*[?？]?$", stripped):
            continue  # 疑問句不是聲稱
        if any(p.search(sentence) for p in CLAIM_RES):
            return True
    return False


# ── 驗證指令判斷：切段後看首詞 ───────────────────────────
ENV_ASSIGN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
WRAPPERS = {"env", "time", "nice", "command", "exec", "sudo"}
# 「工具 子指令」形式的執行器：uv run pytest、poetry run pytest、bundle exec rspec
RUNNER_SHELLS = {("uv", "run"), ("poetry", "run"), ("pipenv", "run"), ("bundle", "exec"), ("hatch", "run"), ("pdm", "run")}
# 套件管理與 make 的帶值旗標：跳過旗標與它的值，再看子指令
VALUE_FLAGS = {"--filter", "-F", "--prefix", "--cwd", "-C", "--dir", "-w", "--workspace", "-f", "--file", "--directory"}
PKG_RUNNERS = {"npm", "pnpm", "yarn", "bun"}
PKG_SCRIPTS = {"test", "lint", "typecheck", "check", "build", "verify"}
NPX = {"npx", "bunx"}
NPX_TOOLS = {"jest", "vitest", "tsc", "eslint", "playwright", "mocha", "ava", "cypress"}
DIRECT_TOOLS = {
    "pytest", "jest", "vitest", "mocha", "rspec", "phpunit", "ruff", "eslint", "tsc", "mypy",
    "pyright", "shellcheck", "playwright", "tox", "nox", "bats", "ctest", "flake8", "pylint",
}
SUBCOMMAND_TOOLS = {
    "go": {"test", "vet"},
    "cargo": {"test", "clippy", "check", "nextest"},
    "dotnet": {"test"},
    "mvn": {"test", "verify"},
    "gradle": {"test", "check"},
    "make": {"test", "check", "lint", "verify"},
    "swift": {"test"},
    "deno": {"test", "lint", "check"},
}
SCRIPT_PATH_RE = re.compile(
    r"(^|/)(tests?/[^ ]+|[^/ ]+\.test\.sh|scripts/(check|lint)-[^/ ]+|scripts/[^/ ]*-check\.sh|scripts/audit\.sh)$"
)


def tokens_of(segment: str) -> List[str]:
    try:
        return shlex.split(segment, comments=False, posix=True)
    except ValueError:
        return segment.split()


def strip_prefix(tokens: List[str]) -> List[str]:
    i = 0
    while i < len(tokens):
        tok = tokens[i]
        if ENV_ASSIGN.match(tok):
            i += 1
        elif tok in WRAPPERS:
            i += 1
        elif tok == "timeout":
            i += 1
            while i < len(tokens) and tokens[i].startswith("-"):
                i += 1
            if i < len(tokens):
                i += 1  # 時間
        elif tok in ("cd", "pushd"):
            return []  # cd 自己不是驗證；後面的段另外判斷
        elif i + 1 < len(tokens) and (tok, tokens[i + 1]) in RUNNER_SHELLS:
            i += 2
        else:
            break
    return tokens[i:]


def skip_flags(args: List[str]) -> List[str]:
    """拿掉開頭的旗標（帶值旗標連同值一起），回傳剩下的參數。"""
    i = 0
    while i < len(args) and args[i].startswith("-"):
        flag = args[i]
        i += 1
        if flag in VALUE_FLAGS and "=" not in flag and i < len(args):
            i += 1
    return args[i:]


def is_script_path(arg: str) -> bool:
    return bool(SCRIPT_PATH_RE.search(arg))


def is_verify_segment(segment: str) -> bool:
    tokens = strip_prefix(tokens_of(segment.strip()))
    if not tokens:
        return False
    head = os.path.basename(tokens[0])
    rest = skip_flags(tokens[1:]) if head in PKG_RUNNERS or head == "make" else tokens[1:]
    nxt = rest[0] if rest else ""
    if head in PKG_RUNNERS:
        if nxt == "run" and len(rest) > 1:
            return rest[1].split(":")[0] in PKG_SCRIPTS
        if nxt in ("dlx", "exec", "x"):
            return len(rest) > 1 and rest[1] in NPX_TOOLS
        return nxt.split(":")[0] in PKG_SCRIPTS
    if head in NPX:
        args = [t for t in rest if not t.startswith("-")]
        return bool(args) and args[0] in NPX_TOOLS
    if head in DIRECT_TOOLS:
        return True
    if head in ("python", "python3") and len(rest) >= 2 and rest[0] == "-m":
        return rest[1] in {"pytest", "unittest", "mypy", "ruff", "tox"}
    if head == "node":
        return "--test" in rest
    if head == "gradlew":
        return bool(set(rest) & SUBCOMMAND_TOOLS["gradle"])
    if head in SUBCOMMAND_TOOLS:
        return nxt in SUBCOMMAND_TOOLS[head]
    if head == "php":
        return rest[:2] == ["artisan", "test"] or (bool(rest) and os.path.basename(rest[0]) == "phpunit")
    if head == "gh":
        return rest[:2] in (["run", "view"], ["run", "watch"], ["pr", "checks"])
    if head in ("bash", "sh", "zsh"):
        args = [t for t in rest if not t.startswith("-")]
        return bool(args) and is_script_path(args[0])
    return is_script_path(tokens[0])


def split_segments(command: str) -> List[str]:
    """只在引號外依 &&、||、;、|、& 與換行切段；引號與反斜線內的分隔符不算。"""
    segments: List[str] = []
    buf: List[str] = []
    quote = ""
    i = 0
    while i < len(command):
        ch = command[i]
        if ch == "\\" and quote != "'" and i + 1 < len(command):
            buf.append(command[i:i + 2])
            i += 2
            continue
        if quote:
            if ch == quote:
                quote = ""
            buf.append(ch)
        elif ch in ("'", '"'):
            quote = ch
            buf.append(ch)
        elif ch in ";|&\n":
            segments.append("".join(buf))
            buf = []
            while i + 1 < len(command) and command[i + 1] in "|&":
                i += 1
        else:
            buf.append(ch)
        i += 1
    segments.append("".join(buf))
    return [seg for seg in segments if seg.strip()]


def is_verify_command(command: Any) -> bool:
    if not isinstance(command, str) or not command.strip():
        return False
    return any(is_verify_segment(seg) for seg in split_segments(command))


# ── 狀態檔（任何異常回傳 None ＝ fail open）─────────────────
def state_dir(create: bool) -> Optional[str]:
    base = os.environ.get("TMPDIR") or "/tmp"
    path = os.path.join(base, f"agreements-verify-{os.getuid()}")
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        if not create:
            return path  # 目錄還沒建：這個使用者從沒記錄過，屬正常狀態
        try:
            # exist_ok：另一個 hook 同時建好也照樣往下驗證 owner、symlink 與權限
            os.makedirs(path, 0o700, exist_ok=True)
        except OSError:
            return None
        st = os.lstat(path)
    except OSError:
        return None
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid():
        return None
    if st.st_mode & 0o077:
        return None
    return path


def valid_ids(data: Dict[str, Any]) -> Tuple[Optional[str], Optional[str]]:
    session = data.get("session_id")
    prompt = data.get("prompt_id")
    if not isinstance(session, str) or not SESSION_RE.match(session):
        return None, None
    if not isinstance(prompt, str) or not prompt or len(prompt) > MAX_PROMPT_ID or "\n" in prompt or "\r" in prompt:
        return session, None
    return session, prompt


def cleanup(directory: str) -> None:
    now = time.time()
    # 清舊檔是順手做的：列不出目錄或刪不掉單一檔案時跳過，不影響這次的紀錄與判斷
    try:
        names = os.listdir(directory)
    except OSError:
        return
    for name in names:
        full = os.path.join(directory, name)
        try:
            st = os.lstat(full)
            if stat.S_ISREG(st.st_mode) and now - st.st_mtime > STALE_SECONDS:
                os.unlink(full)
        except OSError:
            continue


def record(data: Dict[str, Any]) -> None:
    if data.get("hook_event_name") not in (None, "PostToolUse"):
        return
    command = (data.get("tool_input") or {}).get("command") if isinstance(data.get("tool_input"), dict) else None
    if not is_verify_command(command):
        return
    session, prompt = valid_ids(data)
    if not session or not prompt:
        return
    directory = state_dir(create=True)
    if not directory:
        return
    cleanup(directory)
    target = os.path.join(directory, session)
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(target, flags, 0o600)
    except OSError:
        return
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(prompt)


def recorded_prompt(session: str) -> Optional[str]:
    """回傳狀態檔裡的 prompt_id；檔案不存在回傳 ""；其他異常回傳 None（fail open）。"""
    directory = state_dir(create=False)
    if directory is None:
        return None
    target = os.path.join(directory, session)
    try:
        st = os.lstat(target)
    except FileNotFoundError:
        return ""
    except OSError:
        return None
    if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid():
        return None
    try:
        fd = os.open(target, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        with os.fdopen(fd, "r", encoding="utf-8") as f:
            return f.read(MAX_PROMPT_ID + 1).strip()
    except (OSError, UnicodeDecodeError):
        return None


def check(data: Dict[str, Any], lang: str) -> Optional[Dict[str, str]]:
    if data.get("stop_hook_active") is True:
        return None
    if not claims_pass(data.get("last_assistant_message")):
        return None
    session, prompt = valid_ids(data)
    if not session or not prompt:
        return None
    seen = recorded_prompt(session)
    if seen is None or seen == prompt:
        return None
    return {"decision": "block", "reason": REASONS.get(lang, REASONS["zh-TW"])}


def main(argv: List[str]) -> int:
    mode = argv[1] if len(argv) > 1 else ""
    lang = "zh-TW"
    if "--lang" in argv:
        idx = argv.index("--lang")
        if idx + 1 < len(argv):
            lang = argv[idx + 1]
    try:
        data = json.loads(sys.stdin.read())
    except (ValueError, UnicodeDecodeError):
        return 0
    if not isinstance(data, dict):
        return 0
    if mode == "--record":
        record(data)
    elif mode == "--check":
        result = check(data, lang)
        if result:
            print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except Exception:  # noqa: BLE001 — hook 不能讓 Claude 結束不了；任何意外都放行
        sys.exit(0)
