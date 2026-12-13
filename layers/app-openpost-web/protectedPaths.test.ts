import { describe, expect, it } from "vitest";
import { isProtectedPath } from "./protectedPaths.js";
import { G1_PAGES } from "./v2pages/g1.js";
import { G2_PAGES } from "./v2pages/g2.js";
import { G3_PAGES } from "./v2pages/g3.js";

describe("auth guard paths", () => {
  // Every v2 screen needs a signed-in user: without the guard an anonymous visit renders the page, the page
  // throws «Authentication required» and the visitor sees a 500 instead of the sign-in form.
  it.each([...G1_PAGES, ...G2_PAGES, ...G3_PAGES].map((page) => page.route))("guards the v2 screen %s", (route) => {
    expect(isProtectedPath(route.replace(/:[A-Za-z]+/g, "x"))).toBe(true);
  });

  it("leaves the sign-in page and the health check open", () => {
    expect(isProtectedPath("/login")).toBe(false);
    expect(isProtectedPath("/health")).toBe(false);
  });
});
