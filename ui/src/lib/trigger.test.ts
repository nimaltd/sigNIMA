// Run with npm test: Node runs TypeScript as it is.

import assert from "node:assert/strict";
import { test } from "node:test";
import { conditionsOf, levelsOnly, nextWhen, summaryOf, textOf, triggerOf, withChannel } from "./trigger.ts";

test("a trigger is read from the tab's text, and written back the same", () => {
  assert.deepEqual(conditionsOf("D3 high, D0 rise"), [
    { channel: 0, when: "rise" },
    { channel: 3, when: "high" },
  ]);
  assert.equal(textOf(conditionsOf("D3 high, D0 rise")), "D0 rise, D3 high");
  // Phase 5's one SUMP level reads as it was saved.
  assert.deepEqual(triggerOf("D5 low"), { conditions: [{ channel: 5, when: "low" }] });
  assert.equal(triggerOf(""), null);
  assert.deepEqual(conditionsOf("D1 sideways, nonsense, D2 fall"), [{ channel: 2, when: "fall" }]);
});

test("a channel's button goes round what it can wait for", () => {
  assert.equal(nextWhen(undefined, false), "rise");
  assert.equal(nextWhen("rise", false), "fall");
  assert.equal(nextWhen("low", false), undefined);
  // An analyzer that triggers on levels alone.
  assert.equal(nextWhen(undefined, true), "high");
  assert.equal(nextWhen("low", true), undefined);
});

test("one channel's part is changed or taken out, and the trigger is said short", () => {
  let text = withChannel("", 0, "rise");
  text = withChannel(text, 3, "low");
  assert.equal(text, "D0 rise, D3 low");
  assert.equal(summaryOf(text, (channel) => ["CLK", "MOSI", "MISO", "CS"][channel]), "CLK↑ CS=0");
  assert.equal(withChannel(text, 0, undefined), "D3 low");
  assert.equal(levelsOnly("D3 low"), true);
  assert.equal(levelsOnly(text), false);
});
