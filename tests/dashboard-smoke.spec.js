const { expect, test } = require("@playwright/test");

test("dashboard loads without console errors or horizontal overflow", async ({ page }) => {
  const consoleErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message));

  await page.goto("/");

  await expect(page).toHaveTitle("AI Chief of Staff");
  await expect(page.getByText("Morning Command Center")).toBeVisible();
  await expect(page.getByRole("button", { name: "Brief" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Decisions\s+4/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Delegation\s+2/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Triage\s+20/ })).toBeVisible();

  const hasHorizontalOverflow = await page.evaluate(() => (
    document.documentElement.scrollWidth > document.documentElement.clientWidth
  ));

  expect(hasHorizontalOverflow).toBe(false);
  expect(consoleErrors).toEqual([]);
});
