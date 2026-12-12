---
source_sha256: e6bf567d6888c8857f8ee94107f9705b9282fab354fa31dd84d263914d49c6ba
category: collaboration
tier: core
sources:
  - https://code.claude.com/docs/en/best-practices
  - https://github.com/obra/superpowers
incidents:
  - "A commit hook checked only the main worktree, so changes in another worktree were treated as passing tests"
  - "A pipe after the test command swallowed the exit code, reporting 0 even on failure"
  - "Appending `; echo $?` to a test command to report the exit code made it miss the permission allowlist; it was blocked, and even plain test runs and commits stopped to ask"
last_reviewed: 2026-11-24
enforced_by:
  - audit:debug-statements
---

# Verification loop: completion needs evidence

## Define "done" before you start <!-- 慣例 -->

Before each task, name a check that can produce "pass" or "fail": which test to run, which command, which screen to look at. If you can't name one, confirm the acceptance criteria with the user first.

## Attach evidence when reporting completion <!-- 慣例 -->

A "done" report must include the **commands actually run** and the **key output**, e.g. the number of tests passed and failed, the key output lines, a screenshot. "Should pass" is not "passed": without evidence it isn't done; report it as "unverified".

The same goes for git and file operations: before reporting "committed", "reverted", or "deleted", check the real state with read-only commands (`git log`, `git status`, `ls`); don't conclude from conversation memory alone.

With this project's Claude Code plugin installed, a Stop hook blocks once when a reply says the tests passed but no test or check command succeeded in that turn (`scripts/verify-claims.sh`).

## Checks can lie too

**Why:** Each of these is a real case of "looked green, wasn't actually verified":

- A commit hook checked only staged files in the main worktree, while the changes were in another worktree. The hook saw "no changes", skipped, and that was taken as tests passing.
- When running the full test suite in the background, the script ended with `| tail`, which swallowed the exit code and reported 0 even on failure.
- A test file passed on its own but failed from running out of memory when the whole suite ran together.
- A UI change was checked only in the HMR view, while the new CSS class was never actually compiled in.

**How:**

- "Skipped" is not "passed". When you see skipped, 0 tests, or no output, track down why.
- Run test commands on their own, without a trailing pipe or `; echo $?`: a pipe replaces the exit code with the last command's, and `echo` makes the command miss the permission allowlist. Use the passed and failed counts in the output as evidence; only in scripts or background runs use `set -o pipefail` or save the exit code and `exit $rc`.
- For wide-impact changes, run the full test suite, not just the related files.
- Check UI changes on the real page and take a screenshot; don't stop at whether the build succeeded.
