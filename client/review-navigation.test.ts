import assert from "node:assert/strict";
import { test } from "node:test";
import { navigationIndex } from "./review-navigation.js";

test("navigation enters the list at the first row and stops at the ends", () => {
  assert.equal(navigationIndex(0, null, 1), null);
  assert.equal(navigationIndex(4, null, 1), 0);
  assert.equal(navigationIndex(4, null, -1), 0);
  assert.equal(navigationIndex(4, 1, 1), 2);
  assert.equal(navigationIndex(4, 1, -1), 0);
  assert.equal(navigationIndex(4, 3, 1), null);
  assert.equal(navigationIndex(4, 0, -1), null);
});
