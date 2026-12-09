# Verify: Hosting & environments · spec 0001 · updated 2026-12-09
_Steps derived from spec 0001 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones._

## Preview branch cleanup (AC-9)

The `delete` and `schedule` triggers always run the workflow file on `main`, and so does "Run workflow" in the Actions tab. Run these steps after PR #36 is merged.

### Setup
- [ ] GitHub repo settings: secret `NEON_API_KEY` and variable `NEON_DEV_PROJECT_ID` = `billowing-mountain-10438576` (the dev project, never prod) → both present → AC-9

### UI / manual
- [ ] Merge or close a PR that had a preview → the "Preview DB cleanup" run for that PR logs `Deleted Neon branch 'preview/<branch>'`, and `preview/<branch>` is gone from the dev project in the Neon console → AC-9
- [ ] The same merge also deletes the head branch, so a `delete` run follows → it logs `No Neon branch named …` or `already gone`, and still succeeds → AC-9
- [ ] Push a branch without opening a PR, let it get a preview (Neon branch `preview/<branch>` appears), then delete the Git branch on GitHub → the `delete` run removes `preview/<branch>` → AC-9
- [ ] Recreate a dangling one: push a branch, wait for its Neon branch, then delete the Git branch while the workflow secret is missing (or the run is disabled), restore the secret, then use Actions → Preview DB cleanup → Run workflow → the sweep deletes it and logs `Keeping …` for every branch with an open Git branch → AC-9
- [ ] After a sweep, the dev project still has `main`, `ci` and `verify-orders-schema`, and every `preview/*` branch whose Git branch still exists → AC-9 (only Vercel created `preview/*` branches are ever touched)
- [ ] Close a Dependabot PR → the cleanup job is skipped, and the Dependabot branch never had a Vercel preview or a Neon branch (`vercel.json` `ignoreCommand`) → AC-9
- [ ] Remove `NEON_API_KEY` temporarily and run the workflow → it ends green with the warning "Preview DB cleanup skipped" and deletes nothing → AC-9

### Value sourcing
- [ ] Branch to delete on PR close: the run log names `preview/` + the PR's head branch, with slashes kept (e.g. `preview/feat/x`) → matches the Neon name → AC-9
- [ ] Branch to delete on branch delete: the run log names `preview/` + the deleted branch → AC-9
- [ ] Branches to sweep: the run log lists each `preview/*` branch as kept or deleted, in line with GitHub's branch list → AC-9

## Acceptance criteria coverage
- AC-9: PR close (step 1), branch delete (steps 2 and 3), daily sweep (steps 4 and 5), Dependabot skip (step 6). Other ACs are covered by the remaining milestones.
