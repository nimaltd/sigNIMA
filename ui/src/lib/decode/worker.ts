// The Worker decoders run in, away from the window: a slow decoder cannot
// stop it, and one that never ends is stopped from outside. It has no way to
// the app, and the page's rules keep it from the network.

/// <reference lib="webworker" />

import { type Decoder, type Output, type Signal, problemOf, run } from "./engine";
import { type InspectRequest, type Inspected, type RunRequest, type UseResult, kindOf } from "./messages";
import { describe, packetDecoder } from "./packet";

/** A decoder from its file: a packet description read, or JavaScript loaded as a module, through a Blob URL. */
async function load(code: string, file: string): Promise<Decoder> {
  if (kindOf(file) === "packet") return packetDecoder(describe(code, file));
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try {
    const module = await import(/* @vite-ignore */ url);
    return module.default as Decoder;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A thrown thing as words, with the line it came from when the message has none. */
function words(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const line = /blob:[^)\s]*?:(\d+):(\d+)/.exec(error.stack ?? "");
  return line ? `${error.message} (line ${line[1]})` : error.message;
}

async function inspect(request: InspectRequest): Promise<Inspected[]> {
  const out: Inspected[] = [];
  for (const file of request.files) {
    try {
      const decoder = await load(file.code, file.file);
      const problem = problemOf(decoder);
      if (problem) {
        out.push({ key: file.key, problem });
        continue;
      }
      out.push({
        key: file.key,
        meta: {
          id: decoder.id,
          name: decoder.name,
          description: decoder.description ?? "",
          channels: decoder.channels ?? [],
          optional: decoder.optional ?? [],
          options: decoder.options ?? {},
          rows: decoder.rows,
          on: decoder.on,
          group: decoder.group === "device" ? "device" : undefined,
        },
      });
    } catch (error) {
      out.push({ key: file.key, problem: words(error) });
    }
  }
  return out;
}

async function decode(request: RunRequest): Promise<UseResult[]> {
  const deadline = Date.now() + request.seconds * 1000;
  const results: UseResult[] = [];
  const outputs: Output[][] = [];
  for (const use of request.uses) {
    try {
      const decoder = await load(use.code, use.file);
      const signals: Record<string, Signal> = {};
      for (const [pin, channel] of Object.entries(use.pins)) {
        const data = request.signals[channel];
        if (data) signals[pin] = { initial: data[0] === 1, edges: data.subarray(1) };
      }
      const result = run(decoder, {
        signals,
        samplerate: request.samplerate,
        samples: request.samples,
        options: use.options,
        input: use.on === undefined ? [] : (outputs[use.on] ?? []),
        deadline,
      });
      outputs.push(result.outputs);
      results.push({ annotations: result.annotations, problem: result.problem });
    } catch (error) {
      outputs.push([]);
      results.push({ annotations: [], problem: words(error) });
    }
  }
  return results;
}

self.onmessage = async (event: MessageEvent<RunRequest | InspectRequest>) => {
  const request = event.data;
  if (request.kind === "inspect") {
    self.postMessage({ kind: "inspected", files: await inspect(request) });
  } else {
    self.postMessage({ kind: "decoded", results: await decode(request) });
  }
};
