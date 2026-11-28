// What the window and the decoders' Worker say to each other.

import type { Annotation, OptionMeta, Pin } from "./engine";

/** What a decoder file says it is. */
export type DecoderInfo = {
  id: string;
  name: string;
  description: string;
  channels: Pin[];
  optional: Pin[];
  options: Record<string, OptionMeta>;
  rows: Record<string, string>;
  on?: string;
};

export type InspectRequest = { kind: "inspect"; files: { key: string; code: string }[] };

/** A file read as a decoder, or why it is not one. */
export type Inspected = { key: string; meta?: DecoderInfo; problem?: string };

export type RunRequest = {
  kind: "run";
  samplerate: number;
  samples: number;
  /** The channels the decoders read, by number: the level at 0, then the edges. */
  signals: Record<number, Float64Array>;
  /** In order: a decoder on top comes after the one it is on. */
  uses: {
    code: string;
    pins: Record<string, number>;
    options: Record<string, unknown>;
    /** The place in `uses` of the decoder this one is on. */
    on?: number;
  }[];
  /** How long all of them may take together. */
  seconds: number;
};

export type UseResult = { annotations: Annotation[]; problem?: string };
