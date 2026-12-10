// Pins the Sentry wiring from spec 0003: the build wrapper's tunnel, source
// map and release options (AC-4, AC-5), the proxy staying off the tunnel path,
// the browser SDK reporting errors only (AC-5, AC-11), the server SDK loading
// only on Node (AC-6), and the branded pages existing (AC-1, AC-2, AC-3).
// Config files are matched as text, like tests/tooling-config.test.ts.

import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { config } from "@/proxy";

const nextConfig = readFileSync("next.config.ts", "utf8");
const server = readFileSync("src/instrumentation.ts", "utf8");
const client = readFileSync("src/instrumentation-client.ts", "utf8");

describe("withSentryConfig", () => {
  it("wraps the Next config", () => {
    expect(nextConfig).toMatch(/export default withSentryConfig\(nextConfig,/);
  });

  it("tunnels browser reports through /monitoring", () => {
    expect(nextConfig).toContain('tunnelRoute: "/monitoring"');
  });

  it("deletes client source maps after upload", () => {
    expect(nextConfig).toContain("sourcemaps: { delete: true }");
  });

  it("names the release after the commit", () => {
    expect(nextConfig).toContain(
      "release: { name: process.env.VERCEL_GIT_COMMIT_SHA }",
    );
  });

  it("inlines the environment and release for the browser", () => {
    expect(nextConfig).toContain(
      "NEXT_PUBLIC_VERCEL_ENV: process.env.VERCEL_ENV",
    );
    expect(nextConfig).toContain(
      "NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA: process.env.VERCEL_GIT_COMMIT_SHA",
    );
  });
});

describe("proxy matcher", () => {
  it("never covers the tunnel", () => {
    // Only fixed prefixes, none of them the tunnel. A catch-all pattern would
    // need an explicit `monitoring` exclusion.
    for (const pattern of config.matcher) {
      expect(pattern).toMatch(/^\/(account|admin|checkout)\//);
    }
  });
});

describe("Sentry init", () => {
  it.each([
    ["server", server],
    ["browser", client],
  ])(
    "the %s SDK is gated, scrubbed and collects no personal data",
    (_name, source) => {
      expect(source).toContain("reportingEnabled(");
      expect(source).toContain("dataCollection: DATA_COLLECTION");
      expect(source).toContain("beforeSend: scrubEvent");
      expect(source).not.toMatch(/tracesSampleRate|profilesSampleRate/);
      expect(source).not.toMatch(/enableLogs/);
    },
  );

  it("the browser SDK has no replay and drops tracing and sessions", () => {
    expect(client).not.toMatch(/replayIntegration|replaysSessionSampleRate/);
    expect(client).toContain('integration.name !== "BrowserTracing"');
    expect(client).toContain('integration.name !== "BrowserSession"');
  });

  it("the server SDK loads only on Node", () => {
    expect(server).toContain('process.env.NEXT_RUNTIME !== "nodejs"');
    expect(existsSync("sentry.edge.config.ts")).toBe(false);
    expect(existsSync("src/sentry.edge.config.ts")).toBe(false);
  });

  it("the server SDK sends log messages without a synthetic stack", () => {
    // Every log.warn comes from the same lines in log.ts, so a stack would
    // title them all "<anonymous>" and group them into one issue.
    expect(server).toContain("attachStacktrace: false");
  });

  it("tags the digest before capturing request errors", () => {
    const tag = server.indexOf('scope.setTag("digest", digest)');
    const capture = server.indexOf("Sentry.captureRequestError(");
    expect(tag).toBeGreaterThan(-1);
    expect(capture).toBeGreaterThan(tag);
  });
});

describe("branded pages", () => {
  it.each(["not-found.tsx", "error.tsx", "global-error.tsx"])(
    "src/app/%s exists",
    (file) => {
      expect(existsSync(`src/app/${file}`)).toBe(true);
    },
  );

  it("error boundaries never render the error message or stack", () => {
    const view = readFileSync("src/components/error-view.tsx", "utf8");
    expect(view).not.toMatch(/error\.message|error\.stack/);
    expect(view).toContain("retry()");
  });

  // Next's production onCaughtError only console.errors what error.tsx and
  // global-error.tsx catch, so the browser SDK never sees it. The view reports
  // browser errors itself, and skips server ones (they carry a digest and
  // onRequestError already sent them).
  it("error boundaries report browser errors, not server ones", () => {
    const view = readFileSync("src/components/error-view.tsx", "utf8");
    expect(view).toMatch(/if \(!digest\) Sentry\.captureException\(error\)/);
  });

  it("error and global error pages both render the reporting view", () => {
    for (const file of ["error.tsx", "global-error.tsx"]) {
      expect(readFileSync(`src/app/${file}`, "utf8")).toMatch(
        /<ErrorView error=\{error\} retry=\{retry\} \/>/,
      );
    }
  });

  it("Next still swallows caught errors in production (if this fails, recheck the reporting above)", () => {
    const callbacks = readFileSync(
      "node_modules/next/dist/client/react-client-callbacks/error-boundary-callbacks.js",
      "utf8",
    );
    expect(callbacks).toMatch(
      /\} else \{\s*devToolErrorMod\.originConsoleError\(thrownValue\);\s*\}/,
    );
  });
});
