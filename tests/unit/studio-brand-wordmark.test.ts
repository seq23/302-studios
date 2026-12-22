import { readFileSync } from "node:fs";
// A client's studio shows its own logo beside its name (panel decision 7): an <img> (never inline
// SVG), the name as text, alt text, and the old square mark only when there is no logo.
import { afterEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setStudio, type Studio } from "../../app/lib/studio-current";

const base: Studio = {
  slug: "x",
  appName: "Example Boutique",
  ownerName: "Ada",
  wordmark: { name: "Example Boutique", mark: "▪" },
  chrome: null,
};
// @ts-expect-error the app's .tsx is typechecked by tsconfig.json (DOM + JSX), not this worker-typed test config
const loadWordmark = async () => (await import("../../app/components/Wordmark")).Wordmark;
const html = async (size?: "md" | "lg") => renderToStaticMarkup(createElement(await loadWordmark(), { size }));

afterEach(() => setStudio({ ...base, logo: false }));

describe("Wordmark with a client logo", () => {
  it("no logo: the mark and the name, no image", async () => {
    setStudio({ ...base });
    const h = await html();
    expect(h).toContain("▪");
    expect(h).toContain("Example Boutique");
    expect(h).not.toContain("<img");
  });

  it("a logo: an img from /api/studio/logo plus the name text, and no square mark", async () => {
    setStudio({ ...base, logo: true });
    const h = await html();
    expect(h).toContain('src="/api/studio/logo"');
    expect(h).toContain("<img");
    expect(h).toContain("Example Boutique");
    expect(h).not.toContain("▪");
    expect(h).not.toContain("<svg");
  });

  it("a long client name wraps beside its logo instead of widening the card (seen at 390 px)", async () => {
    setStudio({ ...base, logo: true });
    expect(await html("lg")).toContain("wordmark-has-logo");
    setStudio({ ...base });
    expect(await html("lg")).not.toContain("wordmark-has-logo");
    const css = readFileSync("app/styles/setup.css", "utf8");
    expect(css).toMatch(/\.wordmark-has-logo \.wordmark-name\s*\{[^}]*white-space:\s*normal/);
  });

  it("the sign-in size is 64px and the header 32px", async () => {
    setStudio({ ...base, logo: true });
    expect(await html("lg")).toContain('width="64"');
    expect(await html()).toContain('width="32"');
  });

  it("the image alt is the studio name (panel decision 7)", async () => {
    setStudio({ ...base, logo: true });
    const h = await html();
    expect(h).toContain('alt="Example Boutique"');
  });

  it("logo flag anything but true shows no image", async () => {
    setStudio({ ...base, logo: "yes" as unknown as boolean });
    expect(await html()).not.toContain("<img");
  });
});
