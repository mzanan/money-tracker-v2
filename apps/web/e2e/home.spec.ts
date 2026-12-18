import { SITE_NAME } from "../src/lib/site";
import { expect, test } from "./fixtures";

test("home renders the app name", async ({ page }) => {
  await page.goto("/");

  await expect(page).toHaveTitle(SITE_NAME);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(SITE_NAME);
});
