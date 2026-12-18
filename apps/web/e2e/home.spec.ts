import { convexOrigins } from "../src/lib/convex";
import { SITE_NAME } from "../src/lib/site";
import { expect, test } from "./fixtures";

test("home renders the app name", async ({ page }) => {
  await page.goto("/");

  await expect(page).toHaveTitle(SITE_NAME);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(SITE_NAME);
});

test("a signed-out visitor opens the Google sign-in modal", async ({
  page,
}) => {
  await page.goto("/");

  await page.getByRole("button", { name: "Sign in with Google" }).click();
  await expect(
    page.getByRole("button", { name: /Continue with Google/ }),
  ).toBeVisible();
  await expect(page.getByText(`Sign in to ${SITE_NAME}`)).toBeVisible();
});

test("every page carries a nonce-based content security policy", async ({
  page,
}) => {
  const response = await page.goto("/");
  const csp = response?.headers()["content-security-policy"] ?? "";

  expect(csp).toContain("'strict-dynamic'");
  expect(csp).toMatch(/'nonce-[^']+'/);
  expect(csp).toContain("base-uri 'self'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toMatch(/img-src [^;]*data:/);
  for (const origin of convexOrigins(process.env.NEXT_PUBLIC_CONVEX_URL!)) {
    expect(csp).toMatch(new RegExp(`connect-src [^;]*${origin}`));
  }
});

test("the page colors follow the system color scheme", async ({ page }) => {
  const colorsFor = async (colorScheme: "light" | "dark") => {
    await page.emulateMedia({ colorScheme });
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    return page.evaluate(() => ({
      background: getComputedStyle(document.body).backgroundColor,
      text: getComputedStyle(document.querySelector("h1")!).color,
    }));
  };

  const light = await colorsFor("light");
  const dark = await colorsFor("dark");

  expect(dark.background).not.toBe(light.background);
  expect(dark.text).not.toBe(light.text);
});
