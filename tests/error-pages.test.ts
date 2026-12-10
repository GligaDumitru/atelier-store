import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ErrorPage from "@/app/error";
import GlobalError from "@/app/global-error";
import NotFound, { metadata as notFoundMetadata } from "@/app/not-found";
import { ErrorView } from "@/components/error-view";

// Spec 0003: the branded pages, rendered for real. `monitoring-config.test.ts`
// pins the same rules on the source text; these check what a visitor and
// Sentry actually get.

const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureException }));

// Server rendering never runs effects. Run them during render instead, so the
// view's reporting effect is observable without a browser.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, useEffect: (effect: () => void) => void effect() };
});

// next/font only works inside the Next build.
vi.mock("../src/app/fonts", () => ({ htmlClassName: "fonts-under-test" }));

// The real shell renders the session aware site header; this stand in keeps
// the props so the test can check the page asked for the site chrome.
vi.mock("@/components/page-shell", () => ({
  PageShell: ({
    title,
    eyebrow,
    children,
  }: {
    title: string;
    eyebrow?: string;
    children: ReactNode;
  }) =>
    createElement(
      "div",
      { "data-shell": "site" },
      createElement("p", null, eyebrow),
      createElement("h1", null, title),
      children,
    ),
}));

function serverError(message: string, digest: string) {
  return Object.assign(new Error(message), { digest });
}

function renderView(error: unknown, retry: () => void = () => {}) {
  return renderToStaticMarkup(createElement(ErrorView, { error, retry }));
}

/** Depth first search of a rendered element tree for the first `type` node. */
function findElement(
  node: ReactNode,
  type: string,
): { props: Record<string, unknown> } | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);
      if (found) return found;
    }
    return undefined;
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
  if (node.type === type) {
    return node as unknown as { props: Record<string, unknown> };
  }
  return findElement(node.props.children, type);
}

beforeEach(() => {
  captureException.mockClear();
});

describe("ErrorView", () => {
  it("shows the branded apology, Try again and Go home (covers: AC-2)", () => {
    const html = renderView(new Error("boom"));

    expect(html).toContain("Something went wrong on our side");
    expect(html).toContain("your bag is still saved");
    expect(html).toMatch(/<button type="button"[^>]*>Try again<\/button>/);
    expect(html).toMatch(/<a [^>]*href="\/"[^>]*>Go home<\/a>/);
  });

  it("never shows the error's message or stack (covers: AC-2, AC-11)", () => {
    const error = serverError(
      "duplicate key for shopper@example.com",
      "1234567890",
    );
    error.stack = "Error: at secretFunction (src/lib/checkout.ts:42)";

    const html = renderView(error);

    expect(html).not.toContain("shopper@example.com");
    expect(html).not.toContain("secretFunction");
    expect(html).not.toContain("checkout.ts");
  });

  it("shows the server digest as the reference code (covers: AC-2, AC-4)", () => {
    const html = renderView(serverError("boom", "3141592653"));

    expect(html).toContain("Reference: 3141592653");
  });

  it.each([
    ["a browser error with no digest", new Error("boom")],
    ["an error with an empty digest", serverError("boom", "")],
    ["a thrown string", "boom"],
    ["a thrown object that only looks like an error", { digest: "123" }],
    ["undefined", undefined],
  ])("shows no reference line for %s (covers: AC-2)", (_, error) => {
    expect(renderView(error)).not.toContain("Reference:");
  });

  it("reports a browser error to Sentry once (covers: AC-5)", () => {
    const error = new Error("thrown in the browser");

    renderView(error);

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(error);
  });

  it("does not report a server error again, since onRequestError already did (covers: AC-5)", () => {
    renderView(serverError("boom", "2718281828"));

    expect(captureException).not.toHaveBeenCalled();
  });

  it("calls retry when Try again is pressed, and not before (covers: AC-2)", () => {
    const retry = vi.fn();
    const tree = ErrorView({ error: new Error("boom"), retry });
    const button = findElement(tree, "button");
    expect(retry).not.toHaveBeenCalled();

    (button?.props.onClick as () => void)();

    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("labels the section with its heading and names the home link", () => {
    const html = renderView(new Error("boom"));

    expect(html).toMatch(/<section [^>]*aria-labelledby="error-title"/);
    expect(html).toMatch(/<h1 id="error-title"/);
    expect(html).toContain('aria-label="Atelier Store, home"');
  });
});

describe("error.tsx", () => {
  it("renders the branded view with the digest and reports nothing for a server error (covers: AC-2)", () => {
    const html = renderToStaticMarkup(
      createElement(ErrorPage, {
        error: serverError("db down", "55555"),
        retry: () => {},
      }),
    );

    expect(html).toContain("Something went wrong on our side");
    expect(html).toContain("55555");
    expect(html).not.toContain("db down");
    expect(captureException).not.toHaveBeenCalled();
  });
});

describe("global-error.tsx", () => {
  it("brings its own document with the store's fonts and a title (covers: AC-3)", () => {
    const html = renderToStaticMarkup(
      createElement(GlobalError, { error: new Error("boom"), retry: () => {} }),
    );

    expect(html).toMatch(/^<html lang="en" class="fonts-under-test">/);
    expect(html).toContain("<body");
    expect(html).toContain(
      "<title>Something went wrong · Atelier Store</title>",
    );
  });

  it("shows the same branded content as the error page (covers: AC-3)", () => {
    const html = renderToStaticMarkup(
      createElement(GlobalError, {
        error: serverError("layout broke", "99999"),
        retry: () => {},
      }),
    );

    expect(html).toContain("Something went wrong on our side");
    expect(html).toContain("Reference: 99999");
    expect(html).toContain("Try again");
    expect(html).not.toContain("layout broke");
  });

  it("reports a browser side root layout error exactly once (covers: AC-3, AC-5)", () => {
    const error = new Error("thrown in the root layout, in the browser");

    renderToStaticMarkup(
      createElement(GlobalError, { error, retry: () => {} }),
    );

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(error);
  });
});

describe("not-found.tsx", () => {
  it("renders the branded message inside the site shell (covers: AC-1)", () => {
    const html = renderToStaticMarkup(createElement(NotFound));

    expect(html).toContain('data-shell="site"');
    expect(html).toContain("Page not found");
    expect(html).toContain("We couldn&#x27;t find that page");
  });

  it("offers Go home and Search (covers: AC-1)", () => {
    const html = renderToStaticMarkup(createElement(NotFound));

    expect(html).toMatch(/<a [^>]*href="\/"[^>]*>Go home<\/a>/);
    expect(html).toMatch(/<a [^>]*href="\/search"[^>]*>Search<\/a>/);
  });

  it("sets a page title (covers: AC-1)", () => {
    expect(notFoundMetadata.title).toBe("Page not found · Atelier Store");
  });

  it("reports nothing to Sentry (covers: AC-12)", () => {
    renderToStaticMarkup(createElement(NotFound));

    expect(captureException).not.toHaveBeenCalled();
  });
});
