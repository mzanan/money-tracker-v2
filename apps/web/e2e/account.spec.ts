import { clerk } from "@clerk/testing/playwright";

import { expect, test } from "./fixtures";
import { TEST_USER } from "./testUser";

test("a signed-in user sees their own name and email", async ({ page }) => {
  await page.goto("/");
  await clerk.signIn({ page, emailAddress: TEST_USER.email });

  await expect(page.getByText(TEST_USER.email)).toBeVisible();
  await expect(page.getByText(TEST_USER.name)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Sign in with Google" }),
  ).toBeHidden();
});
