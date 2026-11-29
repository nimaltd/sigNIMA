// The protocols from sigNIMA-addon: what its index.json says of each, and
// where each stands against what is installed and the sigNIMA running. It has
// no imports, so its tests run in Node.

/** Where sigNIMA-addon's main branch is read from: index.json, and each protocol's file. */
export const ADDONS_RAW = "https://raw.githubusercontent.com/nimaltd/sigNIMA-addon/main/";
export const ADDONS_REPO = "https://github.com/nimaltd/sigNIMA-addon";

/** A protocol, as index.json lists it: the same fields as `Protocol` in src-tauri's addons.rs. */
export type Protocol = {
  id: string;
  name: string;
  description: string;
  version: string;
  /** The lowest sigNIMA it works with. */
  signima: string;
  on?: string;
  /** "device" for a chip or a device; a protocol otherwise. */
  group?: "device";
  file: string;
  size?: number;
  sha256: string;
};

/** A version as three numbers, 1.2.3; null for anything else. */
export function versionOf(text: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Below 0 when `a` is older than `b`, 0 when the same, above 0 when newer. A version that is none is the oldest. */
export function compareVersions(a: string, b: string): number {
  const left = versionOf(a) ?? [0, 0, 0];
  const right = versionOf(b) ?? [0, 0, 0];
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

/** The protocols index.json lists, each checked to have what sigNIMA needs. Throws for anything else. */
export function readIndex(data: unknown): Protocol[] {
  const index = data as { format?: unknown; protocols?: unknown };
  if (!index || index.format !== "sigNIMA addons" || !Array.isArray(index.protocols)) {
    throw new Error("sigNIMA-addon's index.json is not as sigNIMA reads it");
  }
  return index.protocols.filter(
    (item): item is Protocol =>
      !!item &&
      typeof item.id === "string" &&
      typeof item.name === "string" &&
      typeof item.file === "string" &&
      typeof item.sha256 === "string" &&
      versionOf(String(item.version)) !== null &&
      versionOf(String(item.signima)) !== null,
  );
}

/** The groups decoders are listed in, in this order. */
export const GROUPS = ["Protocols", "Devices", "Components on a bus"] as const;
export type Group = (typeof GROUPS)[number];

/**
 * Where a decoder is listed: a protocol, such as UART or SPI; a device with signals of its own, such as a DHT22;
 * or a component read on top of a protocol, such as an ADS1299 on SPI. A file says `group: "device"` for the last two.
 */
export function groupOf(item: { group?: string; on?: string }): Group {
  if (item.group !== "device") return "Protocols";
  return item.on ? "Components on a bus" : "Devices";
}

/** Where a protocol stands. */
export type Standing =
  /** Installed, and the newest this sigNIMA can have. */
  | { kind: "current" }
  /** Installed, with a newer version this sigNIMA can have. */
  | { kind: "update"; to: string }
  /** Not installed, and this sigNIMA can have it. */
  | { kind: "available" }
  /** The newest needs a newer sigNIMA: the one installed, if any, stays. */
  | { kind: "needs"; signima: string };

/**
 * Where the newest of a protocol stands against the version installed, if
 * any, and the sigNIMA running.
 */
export function standing(newest: Protocol, installed: string | undefined, app: string): Standing {
  const runs = compareVersions(newest.signima, app) <= 0;
  if (installed !== undefined && compareVersions(installed, newest.version) >= 0) return { kind: "current" };
  if (!runs) return { kind: "needs", signima: newest.signima };
  return installed === undefined ? { kind: "available" } : { kind: "update", to: newest.version };
}

/** A file's SHA-256, in hex, as index.json has it. */
export async function sha256(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
