// Protects: the built site renders its home page without console errors and serves its build fingerprint.
// Scope: one browser against the local production build started by web/scripts/e2e-gate.sh; no backend calls.
import { expect, test } from "@playwright/test";

test("home page renders without console errors", async ({ page }) => {
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  const res = await page.goto("/");
  expect(res.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(errors).toEqual([]);
});

test("version.json carries the build identity", async ({ request }) => {
  const res = await request.get("/version.json");
  expect(res.status()).toBe(200);
  const v = await res.json();
  expect(v.commit).toMatch(/^[0-9a-f]{40}$/);
  expect(Number.isNaN(Date.parse(v.built_at))).toBe(false);
  expect(v.tree).toMatch(/^[0-9a-f]{40}$/);
});
