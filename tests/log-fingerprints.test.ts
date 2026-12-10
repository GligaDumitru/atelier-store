// Pins the Sentry fingerprints spec 0003 sets for its alerting events
// (index.md, value sourcing): one `order.needs_review` issue per order, and one
// `stripe_webhook.failed` issue per event type ("unverified" before the event
// is verified). Source files are matched as text, like
// tests/monitoring-config.test.ts.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

/** Every `log.<level>("<event>", ...)` call in a source file, as text. */
function calls(source: string, event: string): string[] {
  const found: string[] = [];
  const pattern = new RegExp(
    `log\\.(warn|error)\\(\\s*"${event.replace(".", "\\.")}"`,
    "g",
  );
  for (const match of source.matchAll(pattern)) {
    const open = source.indexOf("(", match.index);
    let depth = 0;
    for (let i = open; i < source.length; i++) {
      if (source[i] === "(") depth++;
      if (source[i] === ")" && --depth === 0) {
        found.push(source.slice(match.index, i + 1));
        break;
      }
    }
  }
  return found;
}

describe("order.needs_review", () => {
  it.each([
    ["src/app/api/stripe/webhook/route.ts", "fingerprint: [result.orderId]"],
    ["src/lib/checkout.ts", "fingerprint: [order.id]"],
  ])("%s groups each flagged order on its own", (path, fingerprint) => {
    const found = calls(read(path), "order.needs_review");
    expect(found.length).toBeGreaterThan(0);
    for (const call of found) expect(call).toContain(fingerprint);
  });
});

describe("order.needs_review after commit", () => {
  it("is never reported from inside the webhook's transaction", () => {
    // applyCheckoutEvent returns the details; the route reports them once
    // the transaction has committed (spec 0003, AC-8).
    expect(
      calls(read("src/lib/checkout-webhook.ts"), "order.needs_review"),
    ).toEqual([]);
  });
});

describe("stripe_webhook.failed", () => {
  const found = calls(
    read("src/app/api/stripe/webhook/route.ts"),
    "stripe_webhook.failed",
  );

  it("groups by event type once the event is verified", () => {
    const applied = found.filter((call) => call.includes("apply_failed"));
    expect(applied).toHaveLength(1);
    expect(applied[0]).toContain("fingerprint: [event.type]");
  });

  it('groups as "unverified" before the event is verified', () => {
    const early = found.filter((call) => !call.includes("apply_failed"));
    expect(early).toHaveLength(3);
    for (const call of early)
      expect(call).toContain('fingerprint: ["unverified"]');
  });
});
