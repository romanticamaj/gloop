// Protects: page titles built from the site name.
// Scope: pure functions in web/lib/site.mjs; no rendering.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageTitle, site } from "../../lib/site.mjs";

test("pageTitle puts the section before the site name", () => {
  assert.equal(pageTitle(), site.name);
  assert.equal(pageTitle("Pricing"), `Pricing · ${site.name}`);
});
