// A capture's trigger, as a tab keeps it: "D0 rise, D3 high", each channel's
// edge or level, all at once, and with analog channels one of them crossing a
// level, or on one side of it: "A1 rise 1.5". It has no imports, so its tests
// run in Node.

/** What a channel must do: the same as `When` in signima-core's trigger.rs. */
export type When = "rise" | "fall" | "edge" | "high" | "low";

/** The same fields as `Condition` in trigger.rs. */
export type Condition = { channel: number; when: When };

/** An analog channel's part: the same fields as `Level` in trigger.rs. High is above the level, low below it. */
export type Level = { channel: number; when: When; level: number };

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

/** How an analog channel's button shows what it waits for. */
export const LEVEL_MARKS: Record<When, string> = { rise: "↑", fall: "↓", edge: "↕", high: ">", low: "<" };

/** In words, before the level. */
export const LEVEL_WORDS: Record<When, string> = {
  rise: "rises through",
  fall: "falls through",
  edge: "crosses",
  high: "is above",
  low: "is below",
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

/** The analog level in a trigger as the tab keeps it, "A1 rise 1.5"; null for none. */
export function levelOf(text: string): Level | null {
  for (const part of text.split(",")) {
    const match = /^\s*A(\d+)\s+(\w+)\s+(\S+)\s*$/.exec(part);
    if (!match || !WHENS.includes(match[2] as When)) continue;
    const level = Number(match[3]);
    if (Number.isFinite(level)) return { channel: Number(match[1]), when: match[2] as When, level };
  }
  return null;
}

/** A trigger as the tab keeps it. */
export function textOf(conditions: Condition[], level: Level | null = null): string {
  const parts = [...conditions]
    .sort((a, b) => a.channel - b.channel)
    .map((condition) => `D${condition.channel} ${condition.when}`);
  if (level) parts.push(`A${level.channel} ${level.when} ${level.level}`);
  return parts.join(", ");
}

/** What Rust takes: the same fields as `Trigger` in trigger.rs, its analog level only for a capture with analog channels; null for none. */
export function triggerOf(text: string, analog = false): { conditions: Condition[]; analog?: Level } | null {
  const conditions = conditionsOf(text);
  const level = analog ? levelOf(text) : null;
  if (level) return { conditions, analog: level };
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
  return textOf(when ? [...others, { channel, when }] : others, levelOf(text));
}

/** The trigger with its analog level changed, or taken out: there is one at most. */
export function withLevel(text: string, level: Level | null): string {
  return textOf(conditionsOf(text), level);
}

/** The trigger, short, with the channels' names: "CLK↑ CS=0", and "A1↑1.5" given the analog channels' names; empty for none. */
export function summaryOf(text: string, name: (channel: number) => string, analogName?: (channel: number) => string): string {
  const parts = conditionsOf(text).map((condition) =>
    condition.when === "high" || condition.when === "low"
      ? `${name(condition.channel)}=${MARKS[condition.when]}`
      : `${name(condition.channel)}${MARKS[condition.when]}`,
  );
  const level = levelOf(text);
  if (level && analogName) parts.push(`${analogName(level.channel)}${LEVEL_MARKS[level.when]}${level.level}`);
  return parts.join(" ");
}

/** Whether an analyzer that triggers on levels can take it. */
export function levelsOnly(text: string): boolean {
  return conditionsOf(text).every((condition) => condition.when === "high" || condition.when === "low");
}
