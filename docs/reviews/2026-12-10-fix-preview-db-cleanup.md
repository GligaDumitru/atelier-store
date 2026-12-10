# Review, fix/preview-db-cleanup, 2026-12-10

**Reviewed by**: Sonnet 5.5 (author on unknown model)
**Scope**: 3 files, branch vs main (uncommitted)
**Verdict**: Approve with nits

## Summary
`sweep` now lists Neon preview branches before the GitHub branch list, closing the race where a branch pushed mid run (preview created after the Git read) looked orphaned and its database was deleted. The reorder is correct: a preview exists only after its Git branch, so a later Git read always contains it. A regression test with a stateful fake `gh` proves it. No blockers or majors.

## Minor
### 🟡 Empty-project test does not pin the new "no gh calls" behavior, `tests/preview-db-cleanup.test.ts:352`
**Problem**: With an empty Neon list, `sweep` now returns before any `gh` call. The test only checks the message and exit 0.
**Why it matters**: A later reorder back would pass this test while reintroducing a needless GitHub dependency (an empty project failing on a GitHub outage) and, more importantly, would not be noticed.
**Suggested fix**: Assert the fake log has no `gh ` line in that test, and likewise that the refuse-to-sweep test still lists Neon first.

### 🟡 Fake gh ordering detection depends on the curl log string, `tests/preview-db-cleanup.test.ts:77`
**Problem**: "Neon listed" is `log.includes("GET /branches")`, coupled to fake curl's log format and to a `GET /branches` ever being logged. It is sound today (curl logs `GET /branches?limit=100`; `gh api repos/x` for the default branch does not match `/branches`; the log is created empty in `beforeEach`; the test fails against the old order because the log is empty at the first gh call).
**Why it matters**: If the log format changes, the test silently degrades to "branch never appears" and would fail loudly (not pass falsely), so risk is low; only a note.
**Suggested fix**: Optional comment on the coupling next to the fake curl log line.

## Nits
- ⚪ `.github/workflows/preview-db-cleanup.yml:157`, the comment is good; could also note that the residual window (a Git branch deleted mid run) is harmless because the next sweep catches it.

## Strengths
- Root cause fix is minimal and the ordering argument is stated in a comment where the next editor will see it.
- The new test discriminates: it fails on the old order and passes on the new, and other sweep paths (refuse-to-sweep still has Neon rows, so it still exercises the guard; empty project exits 0) keep their assertions valid.
- Other paths checked: `pull_request` and `delete` paths untouched; failure of the Neon list still returns 1 before any deletion; deletes still gated by the default-branch guard.

## Test coverage
Covered by the new regression test plus the existing sweep, pagination, refusal and empty-project tests. Tests skip on macOS bash 3.2 (no `inherit_errexit`) and run on ubuntu CI. Minor gap: no assertion that an empty project makes no `gh` calls.
