// A capture's trigger, as a tab keeps it: "D0 rise, D3 high", each channel's
// edge or level, all at once. It has no imports, so its tests run in Node.

/** What a channel must do: the same as `When` in signima-core's trigger.rs. */
export type When = "rise" | "fall" | "edge" | "high" | "low";

/** The same fields as `Condition` in trigger.rs. */
export type Condition = { channel: number; when: When };

const WHENS: When[] = ["rise", "fall", "edge", "high", "low"];

/** How a channel's button shows what it waits for. */
export const MARKS: Record<When, string> = { rise: "↑", fall: "↓", edge: "↕", high: "1", low: "0" };

/** In words, for a button's title. */
export const WORDS: Record<When, string> = {
  rise: "rises",
  fall: "falls",
  edge: "rises or falls",
  high: "is high",
  low: "is low",
};

/** A trigger as the tab keeps it, read: "D0 rise, D3 high". Anything else in it is left out. */
export function conditionsOf(text: string): Condition[] {
  const out: Condition[] = [];
  for (const part of text.split(",")) {
    const match = /^\s*D(\d+)\s+(\w+)\s*$/.exec(part);
    if (!match || !WHENS.includes(match[2] as When)) continue;
    const channel = Number(match[1]);
    if (!out.some((condition) => condition.channel === channel)) out.push({ channel, when: match[2] as When });
  }
  return out.sort((a, b) => a.channel - b.channel);
}

/** A trigger as the tab keeps it. */
export function textOf(conditions: Condition[]): string {
  return [...conditions]
    .sort((a, b) => a.channel - b.channel)
    .map((condition) => `D${condition.channel} ${condition.when}`)
    .join(", ");
}

/** What Rust takes: the same fields as `Trigger` in trigger.rs; null for none. */
export function triggerOf(text: string): { conditions: Condition[] } | null {
  const conditions = conditionsOf(text);
  return conditions.length > 0 ? { conditions } : null;
}

/** What a channel's button waits for after a click: none, rise, fall, edge, high, low, and none again. Levels alone for an analyzer that triggers on levels. */
export function nextWhen(when: When | undefined, levelsOnly: boolean): When | undefined {
  const order: (When | undefined)[] = levelsOnly ? [undefined, "high", "low"] : [undefined, ...WHENS];
  const at = order.indexOf(when);
  return order[(at + 1) % order.length];
}

/** The trigger with one channel's part changed, or taken out. */
export function withChannel(text: string, channel: number, when: When | undefined): string {
  const others = conditionsOf(text).filter((condition) => condition.channel !== channel);
  return textOf(when ? [...others, { channel, when }] : others);
}

/** The trigger, short, with the channels' names: "CLK↑ CS=0"; empty for none. */
export function summaryOf(text: string, name: (channel: number) => string): string {
  return conditionsOf(text)
    .map((condition) =>
      condition.when === "high" || condition.when === "low"
        ? `${name(condition.channel)}=${MARKS[condition.when]}`
        : `${name(condition.channel)}${MARKS[condition.when]}`,
    )
    .join(" ");
}

/** Whether an analyzer that triggers on levels can take it. */
export function levelsOnly(text: string): boolean {
  return conditionsOf(text).every((condition) => condition.when === "high" || condition.when === "low");
}
