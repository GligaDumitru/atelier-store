# Known advisories

CI runs `npm audit --audit-level=high` in the `Lint, typecheck, test, build` job. It fails on any high or critical advisory, anywhere in the dependency tree. Advisories below that level pass the gate, and each one we accept is listed here with a reason, so "we know about it" is written down rather than assumed.

Only moderate or lower advisories ever go in this table. A high or critical one is never accepted by documentation alone.

## Accepted for now

Checked on 2026-12-10 with `npm audit --json`. `npm audit` counts this as 4 moderate vulnerabilities, because it reports each package on the path; there is one advisory behind them.

| Advisory | Title | Severity | Package path | Why it is acceptable | Look again when |
|---|---|---|---|---|---|
| [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99) | esbuild enables any website to send any requests to the development server and read the response | moderate | `drizzle-kit` 0.31.x › `@esbuild-kit/esm-loader` › `@esbuild-kit/core-utils` › `esbuild` 0.18.20 (affected: `<=0.24.2`) | `drizzle-kit` is a dev dependency used only by `db:generate`, `db:push` and `db:studio`. It never ships in the Vercel runtime, and `db:migrate` runs through `tsx`, not `drizzle-kit`. The issue needs esbuild's own dev server, which `drizzle-kit` does not start. The only fix is `drizzle-kit` 1.0, still a release candidate that changes the migrations folder every build migrates from. `npm audit fix --force` would downgrade `drizzle-kit` to 0.18.1, which is worse. | `drizzle-kit` 1.0 is stable (scope: Later, "drizzle-kit 1.0"). Move to it in its own change, then delete this row. |

When you add or remove a row, rerun `npm audit` and update the date above.

## When the audit step goes red

The gate reads live registry data, so a newly published high or critical advisory can fail every PR at once, Dependabot's included. Respond in this order:

1. **Bump or replace the package.** Check whether a fixed version exists (`npm audit` names it) and whether Dependabot already opened a security update for it.
2. **Add an npm `overrides` entry** in `package.json` that forces the fixed version of the vulnerable package, if its parent does not allow it yet. Run the full test suite and the build, because the parent was never tested against it.
3. **Last resort, only for a dev only package with no fix:** a PR that switches the CI step to `npm audit --audit-level=high --omit=dev`, adds a row here saying why, and is reverted as soon as a fix ships. Never do this for a package that ships in the runtime.

A registry outage also fails the step. That is not an advisory; rerun the job.
