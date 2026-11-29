// Where sigNIMA is going, phase by phase, as docs/PLAN.md lists it, and
// where to read about it. Menu items that a later phase brings say which one.
// It has no imports, so its tests run in Node as they are.

export type Phase = { number: number; name: string };

/** The phase being built now. Everything in a later one is greyed out or says when it comes. */
export const CURRENT_PHASE = 12;

export const PHASES: Phase[] = [
  { number: 0, name: "Skeleton" },
  { number: 1, name: "Files and waveforms" },
  { number: 2, name: "Decoders" },
  { number: 3, name: "Packets in YAML and JSON" },
  { number: 4, name: "FX2 boards" },
  { number: 5, name: "SUMP over serial" },
  { number: 6, name: "sigrok-cli" },
  { number: 7, name: "Triggers and long captures" },
  { number: 8, name: "More decoders" },
  { number: 9, name: "Help and the builds" },
  { number: 10, name: "Analog channels" },
  { number: 11, name: "More analyzers" },
  { number: 12, name: "1.0" },
];

/** A phase's name, such as "FX2 boards"; "" for a number that is not a phase. */
export function phaseName(number: number): string {
  return PHASES.find((phase) => phase.number === number)?.name ?? "";
}

/** Whether a phase is built, so what it brings can be used. */
export function isBuilt(number: number): boolean {
  return number <= CURRENT_PHASE;
}

export const GITHUB = "https://github.com/nimaltd/sigNIMA";
export const PLAN = `${GITHUB}/blob/main/docs/PLAN.md`;
/** Every part of sigNIMA, step by step, on the website. */
export const HELP = "https://nimaltd.github.io/signima/help/";
