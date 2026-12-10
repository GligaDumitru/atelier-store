// The preview database cleanup workflow (.github/workflows/preview-db-cleanup.yml)
// is a bash script against the Neon and GitHub APIs. These tests pull the
// script out of the committed workflow and run it with fake `curl` and `gh`
// on PATH, so the delete rules (exact names, Vercel created only, never
// default or protected, the sweep's safety check) are pinned without touching
// a real Neon project. Covers AC-9 of spec 0001.
//
// The script needs bash 4.4+ (`shopt -s inherit_errexit`) and jq, like the
// ubuntu-latest runner it runs on. macOS ships bash 3.2, so this file skips
// there and runs in CI.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const workflow = readFileSync(
  ".github/workflows/preview-db-cleanup.yml",
  "utf8",
);

/** The `run: |` block of the workflow's only step, dedented. */
function extractScript(yaml: string): string {
  const lines = yaml.split("\n");
  const start = lines.findIndex((line) => /^\s*run: \|\s*$/.test(line));
  if (start === -1) throw new Error("no `run: |` block in the workflow");
  const runIndent = lines[start].search(/\S/);
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== "" && line.search(/\S/) <= runIndent) break;
    body.push(line);
  }
  const indent = Math.min(
    ...body
      .filter((line) => line.trim() !== "")
      .map((line) => line.search(/\S/)),
  );
  return body.map((line) => line.slice(indent)).join("\n");
}

const script = extractScript(workflow);

const canRun =
  spawnSync("bash", ["-c", "shopt -s inherit_errexit"]).status === 0 &&
  spawnSync("jq", ["--version"]).status === 0;

// Fake curl: serves GET /branches from FAKE_STATE (pages of branches, with a
// pagination cursor) and answers DELETE /branches/<id> with the status set for
// that id (200 by default). Every call is appended to FAKE_LOG.
const fakeCurl = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const after = (flag) => { const i = args.indexOf(flag); return i === -1 ? undefined : args[i + 1]; };
const out = after("--output");
const method = after("--request") || "GET";
const url = new URL(args[args.length - 1]);
const state = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, "utf8"));
const path = url.pathname.replace(/^\\/api\\/v2\\/projects\\/[^/]+/, "");
fs.appendFileSync(process.env.FAKE_LOG, method + " " + path + url.search + "\\n");
let code = 200, body = {};
if (method === "GET" && path === "/branches") {
  const page = Number(url.searchParams.get("cursor") || 0);
  const next = page + 1 < state.pages.length ? String(page + 1) : undefined;
  code = state.getStatus || 200;
  body = { branches: state.pages[page] || [], pagination: next ? { next } : {} };
} else if (method === "DELETE") {
  const id = path.split("/").pop();
  code = (state.deleteStatus || {})[id] || 200;
  body = { branch: { id } };
}
fs.writeFileSync(out, JSON.stringify(body));
process.stdout.write(String(code));
`;

// Fake gh: the repo's default branch and its branch list, from env.
// FAKE_GIT_BRANCHES_AFTER_NEON lists Git branches pushed while the script
// runs: GitHub reports them only once Neon's branches have been listed.
// It knows that from FAKE_LOG, so it relies on the fake curl above logging a
// Neon list as "GET /branches". If that line changes, the mid run test fails.
const fakeGh = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const neonListed = fs.readFileSync(process.env.FAKE_LOG, "utf8").includes("GET /branches");
fs.appendFileSync(process.env.FAKE_LOG, "gh " + args.join(" ") + "\\n");
if (args.some((a) => a.includes("/branches"))) {
  process.stdout.write(process.env.FAKE_GIT_BRANCHES || "");
  if (neonListed) process.stdout.write(process.env.FAKE_GIT_BRANCHES_AFTER_NEON || "");
} else {
  process.stdout.write((process.env.FAKE_DEFAULT_BRANCH || "main") + "\\n");
}
`;

type Branch = {
  id: string;
  name: string;
  creation_source: string;
  default: boolean;
  protected: boolean;
};

const branch = (
  id: string,
  name: string,
  extra: Partial<Omit<Branch, "id" | "name">> = {},
): Branch => ({
  id,
  name,
  creation_source: "vercel",
  default: false,
  protected: false,
  ...extra,
});

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "preview-cleanup-"));
  for (const [name, source] of [
    ["curl", fakeCurl],
    ["gh", fakeGh],
  ]) {
    writeFileSync(join(dir, name), source);
    chmodSync(join(dir, name), 0o755);
  }
  writeFileSync(join(dir, "log"), "");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

type RunOptions = {
  event: "pull_request" | "delete" | "schedule" | "workflow_dispatch";
  prBranch?: string;
  deletedBranch?: string;
  pages?: Branch[][];
  deleteStatus?: Record<string, number>;
  gitBranches?: string[];
  gitBranchesAfterNeon?: string[];
  defaultBranch?: string;
  apiKey?: string;
};

function run(options: RunOptions) {
  writeFileSync(
    join(dir, "state.json"),
    JSON.stringify({
      pages: options.pages ?? [[]],
      deleteStatus: options.deleteStatus,
    }),
  );
  const result = spawnSync("bash", ["-c", script], {
    cwd: dir,
    encoding: "utf8",
    env: {
      NODE_ENV: "test",
      PATH: `${dir}:${process.env.PATH}`,
      HOME: dir,
      NEON_API_KEY: options.apiKey ?? "test-key",
      NEON_PROJECT_ID: "dev-project",
      EVENT_NAME: options.event,
      PR_BRANCH: options.prBranch ?? "",
      DELETED_BRANCH: options.deletedBranch ?? "",
      REPO: "owner/atelier-store",
      GH_TOKEN: "test-token",
      FAKE_STATE: join(dir, "state.json"),
      FAKE_LOG: join(dir, "log"),
      FAKE_GIT_BRANCHES: (options.gitBranches ?? ["main"]).join("\n") + "\n",
      FAKE_GIT_BRANCHES_AFTER_NEON: (options.gitBranchesAfterNeon ?? [])
        .map((b) => `${b}\n`)
        .join(""),
      FAKE_DEFAULT_BRANCH: options.defaultBranch ?? "main",
    },
  });
  const calls = readFileSync(join(dir, "log"), "utf8")
    .split("\n")
    .filter(Boolean);
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    deleted: calls
      .filter((c) => c.startsWith("DELETE"))
      .map((c) => c.split("/").pop()),
    calls,
  };
}

describe("preview DB cleanup workflow: when the job runs", () => {
  it("skips Dependabot PRs and Dependabot branch deletes (covers: AC-9)", () => {
    expect(workflow).toContain("!startsWith(github.head_ref, 'dependabot/')");
    expect(workflow).toContain("!startsWith(github.event.ref, 'dependabot/')");
  });

  it("runs on PR close, branch delete, a daily schedule and on demand (covers: AC-9)", () => {
    expect(workflow).toMatch(/pull_request:\s*\n\s*types: \[closed\]/);
    expect(workflow).toMatch(/\n {2}delete:\s*\n/);
    expect(workflow).toMatch(/schedule:\s*\n\s*- cron: "17 3 \* \* \*"/);
    expect(workflow).toContain("workflow_dispatch:");
  });

  it("reads the dev project id from a repository variable, never a hardcoded id (covers: AC-9)", () => {
    expect(workflow).toContain(
      "NEON_PROJECT_ID: ${{ vars.NEON_DEV_PROJECT_ID }}",
    );
    expect(workflow).toContain("NEON_API_KEY: ${{ secrets.NEON_API_KEY }}");
  });
});

describe.skipIf(!canRun)("preview DB cleanup script", () => {
  it("warns and deletes nothing when the Neon key is missing (covers: AC-9)", () => {
    const result = run({ event: "schedule", apiKey: "" });

    expect(result.status).toBe(0);
    expect(result.output).toContain(
      "::warning title=Preview DB cleanup skipped::",
    );
    expect(result.calls).toEqual([]);
  });

  it("deletes the closed PR's preview branch by exact name, slashes kept (covers: AC-9)", () => {
    const result = run({
      event: "pull_request",
      prBranch: "feat/x",
      pages: [
        [
          branch("br-main", "main", {
            creation_source: "console",
            default: true,
          }),
          branch("br-x", "preview/feat/x"),
          branch("br-x2", "preview/feat/x-2"),
          branch("br-other", "preview/feat/y"),
        ],
      ],
    });

    expect(result.status).toBe(0);
    expect(result.deleted).toEqual(["br-x"]);
    expect(result.output).toContain(
      "Deleted Neon branch 'preview/feat/x' (br-x).",
    );
  });

  it("deletes the preview branch of a deleted Git branch (covers: AC-9)", () => {
    const result = run({
      event: "delete",
      deletedBranch: "fix/cart",
      pages: [[branch("br-cart", "preview/fix/cart")]],
    });

    expect(result.status).toBe(0);
    expect(result.deleted).toEqual(["br-cart"]);
  });

  it("succeeds with nothing to delete when the preview branch is already gone (covers: AC-9)", () => {
    const result = run({
      event: "delete",
      deletedBranch: "feat/x",
      pages: [[branch("br-y", "preview/feat/y")]],
    });

    expect(result.status).toBe(0);
    expect(result.deleted).toEqual([]);
    expect(result.output).toContain(
      "No Neon branch named 'preview/feat/x'; nothing to delete.",
    );
  });

  it("treats a branch deleted in the meantime (404) as success (covers: AC-9)", () => {
    const result = run({
      event: "pull_request",
      prBranch: "feat/x",
      pages: [[branch("br-x", "preview/feat/x")]],
      deleteStatus: { "br-x": 404 },
    });

    expect(result.status).toBe(0);
    expect(result.output).toContain("was already gone");
  });

  it("fails the run when Neon refuses a delete, so the failure is visible", () => {
    const result = run({
      event: "pull_request",
      prBranch: "feat/x",
      pages: [[branch("br-x", "preview/feat/x")]],
      deleteStatus: { "br-x": 500 },
    });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "::error::Deleting Neon branch 'preview/feat/x' returned HTTP 500",
    );
  });

  it.each([
    ["created outside Vercel", { creation_source: "console" }],
    ["protected", { protected: true }],
    ["the default branch", { default: true }],
  ])(
    "never deletes a preview branch that is %s (covers: AC-9)",
    (_label, extra) => {
      const result = run({
        event: "pull_request",
        prBranch: "feat/x",
        pages: [[branch("br-x", "preview/feat/x", extra)]],
      });

      expect(result.status).toBe(0);
      expect(result.deleted).toEqual([]);
    },
  );

  it("never runs a branch name as shell code", () => {
    const name = "feat/$(touch pwned)`touch pwned2`";
    const result = run({ event: "delete", deletedBranch: name, pages: [[]] });

    expect(result.status).toBe(0);
    expect(existsSync(join(dir, "pwned"))).toBe(false);
    expect(existsSync(join(dir, "pwned2"))).toBe(false);
    expect(result.output).toContain(`No Neon branch named 'preview/${name}'`);
  });

  it.each(["schedule", "workflow_dispatch"] as const)(
    "on %s, sweeps preview branches whose Git branch is gone and keeps the rest (covers: AC-9)",
    (event) => {
      const result = run({
        event,
        gitBranches: ["main", "feat/keep"],
        pages: [
          [
            branch("br-main", "main", {
              creation_source: "console",
              default: true,
            }),
            branch("br-ci", "ci", { creation_source: "console" }),
            branch("br-keep", "preview/feat/keep"),
            branch("br-orphan", "preview/feat/orphan"),
            branch("br-manual", "preview/manual", {
              creation_source: "console",
            }),
          ],
        ],
      });

      expect(result.status).toBe(0);
      expect(result.deleted).toEqual(["br-orphan"]);
      expect(result.output).toContain(
        "Keeping 'preview/feat/keep': Git branch 'feat/keep' still exists.",
      );
    },
  );

  it("follows Neon's pagination when sweeping (covers: AC-9)", () => {
    const result = run({
      event: "schedule",
      pages: [
        [branch("br-a", "preview/feat/a")],
        [branch("br-b", "preview/feat/b")],
      ],
    });

    expect(result.status).toBe(0);
    expect(result.deleted).toEqual(["br-a", "br-b"]);
  });

  it("keeps a preview created while the sweep runs, because Neon is listed before Git (covers: AC-9)", () => {
    // feat/new is pushed and gets its preview during the run: Neon already
    // has preview/feat/new, and GitHub lists feat/new from then on.
    const result = run({
      event: "schedule",
      gitBranchesAfterNeon: ["feat/new"],
      pages: [[branch("br-new", "preview/feat/new")]],
    });

    expect(result.status).toBe(0);
    expect(result.deleted).toEqual([]);
    expect(result.output).toContain(
      "Keeping 'preview/feat/new': Git branch 'feat/new' still exists.",
    );
  });

  it("refuses to sweep when GitHub's branch list is missing the default branch", () => {
    const result = run({
      event: "schedule",
      gitBranches: [],
      pages: [[branch("br-a", "preview/feat/a")]],
    });

    expect(result.status).not.toBe(0);
    expect(result.deleted).toEqual([]);
    expect(result.output).toContain("refusing to sweep");
  });

  it("reports an empty dev project instead of failing", () => {
    const result = run({ event: "schedule", pages: [[]] });

    expect(result.status).toBe(0);
    // Neon is listed first, so with nothing to delete GitHub is never asked.
    expect(result.calls.filter((c) => c.startsWith("gh "))).toEqual([]);
    expect(result.output).toContain("No preview branches in the dev project.");
  });
});
