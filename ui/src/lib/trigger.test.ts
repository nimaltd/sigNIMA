// Run with npm test: Node runs TypeScript as it is.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  conditionsOf,
  levelOf,
  levelsOnly,
  nextWhen,
  summaryOf,
  textOf,
  triggerOf,
  withChannel,
  withLevel,
} from "./trigger.ts";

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

test("an analog channel's level is kept beside the logic channels, and sent only with analog channels", () => {
  let text = withLevel("D0 rise", { channel: 1, when: "rise", level: 1.5 });
  assert.equal(text, "D0 rise, A1 rise 1.5");
  assert.deepEqual(levelOf(text), { channel: 1, when: "rise", level: 1.5 });
  // A logic channel changed keeps the level, and the level changed keeps the logic channels.
  text = withChannel(text, 3, "high");
  assert.equal(text, "D0 rise, D3 high, A1 rise 1.5");
  assert.equal(withLevel(text, { channel: 0, when: "low", level: -0.25 }), "D0 rise, D3 high, A0 low -0.25");
  assert.equal(withLevel(text, null), "D0 rise, D3 high");
  assert.deepEqual(triggerOf(text), {
    conditions: [
      { channel: 0, when: "rise" },
      { channel: 3, when: "high" },
    ],
  });
  assert.deepEqual(triggerOf("A1 fall 2", true), { conditions: [], analog: { channel: 1, when: "fall", level: 2 } });
  assert.equal(triggerOf("A1 fall 2"), null);
  assert.equal(levelOf("A1 fall nothing, A2 sideways 1"), null);
  assert.equal(
    summaryOf(text, (channel) => `D${channel}`, (channel) => ["CH1", "CH2"][channel]),
    "D0↑ D3=1 CH2↑1.5",
  );
});
