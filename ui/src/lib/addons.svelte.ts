// The protocols from sigNIMA-addon, as installed here, and as its main branch
// on GitHub has them: installed, updated and taken out from Decode > Protocols.
// Rust keeps the folder; this fetches from GitHub and checks each file against
// its SHA-256 before it is handed over.

import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { ADDONS_RAW, GROUPS, type Protocol, type Standing, compareVersions, groupOf, readIndex, sha256, standing } from "./addons";
import { catalog } from "./decode/catalog.svelte";

/** The same fields as `AddonsState` in src-tauri's addons.rs. */
type State = { folder: string; installed: Record<string, string>; removed: string[]; bundled: Protocol[] };

/** A line of the Protocols window: the newest known of a protocol, and where it stands here. */
export type Row = { protocol: Protocol; installed: string | undefined; removed: boolean; standing: Standing };

class Addons {
  folder = $state("");
  installed: Record<string, string> = $state({});
  removed: string[] = $state([]);
  /** The copy the installer holds. */
  bundled: Protocol[] = $state.raw([]);
  /** What sigNIMA-addon's main branch lists, once it was read. */
  online: Protocol[] | null = $state.raw(null);
  app = $state("0.0.0");
  checking = $state(false);
  /** Why GitHub could not be read, or a protocol not installed. */
  problem = $state("");
  /** The protocol being installed or taken out. */
  busy: string | null = $state(null);

  /** What is installed here, and the version running. */
  async load(): Promise<void> {
    const [state, app] = await Promise.all([invoke<State>("addons_state"), getVersion()]);
    this.folder = state.folder;
    this.installed = state.installed;
    this.removed = state.removed;
    this.bundled = state.bundled;
    this.app = app;
  }

  /** Reads sigNIMA-addon's index.json from GitHub. */
  async check(): Promise<void> {
    this.checking = true;
    try {
      const response = await fetch(`${ADDONS_RAW}index.json`, { cache: "no-store" });
      if (!response.ok) throw new Error(`GitHub answered ${response.status} ${response.statusText}`);
      this.online = readIndex(await response.json());
      this.problem = "";
    } catch (error) {
      this.problem = `Could not read sigNIMA-addon on GitHub: ${error instanceof Error ? error.message : error}`;
    } finally {
      this.checking = false;
    }
  }

  /** Each protocol there is, newest first from GitHub, else from the installer's copy, with where it stands. */
  get rows(): Row[] {
    const newest = new Map<string, Protocol>();
    for (const protocol of [...this.bundled, ...(this.online ?? [])]) {
      const known = newest.get(protocol.id);
      if (!known || compareVersions(protocol.version, known.version) >= 0) newest.set(protocol.id, protocol);
    }
    // By group, as Add decoder lists them, and by name in each.
    const place = (protocol: Protocol) => GROUPS.indexOf(groupOf(protocol));
    return [...newest.values()]
      .sort((a, b) => place(a) - place(b) || a.name.localeCompare(b.name))
      .map((protocol) => {
        const installed = this.installed[protocol.id];
        return { protocol, installed, removed: this.removed.includes(protocol.id), standing: standing(protocol, installed, this.app) };
      });
  }

  /** How many installed protocols have an update this sigNIMA can have. */
  get updates(): number {
    return this.rows.filter((row) => row.standing.kind === "update").length;
  }

  /** How many protocols this sigNIMA can have are not installed, taken out ones too. */
  get available(): number {
    return this.rows.filter((row) => row.standing.kind === "available").length;
  }

  /** How many protocols are new here: not installed, and not taken out by the user. */
  get fresh(): number {
    return this.rows.filter((row) => row.standing.kind === "available" && !row.removed).length;
  }

  /** Fetches a protocol from GitHub, checks it, and installs it in place of the one there. */
  async install(protocol: Protocol): Promise<void> {
    this.busy = protocol.id;
    try {
      const response = await fetch(ADDONS_RAW + protocol.file, { cache: "no-store" });
      if (!response.ok) throw new Error(`GitHub answered ${response.status} ${response.statusText}`);
      const bytes = await response.arrayBuffer();
      if ((await sha256(bytes)) !== protocol.sha256) {
        throw new Error("it is not the file index.json lists: GitHub may be changing it, so try again in a minute");
      }
      // The bytes as they came, a byte-order mark too, so the file written is the one checked.
      const text = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true }).decode(bytes);
      await invoke("addons_install", { protocol, text });
      this.problem = "";
      await this.load();
      await catalog.refresh();
    } catch (error) {
      this.problem = `${protocol.name} was not installed: ${error instanceof Error ? error.message : error}`;
    } finally {
      this.busy = null;
    }
  }

  /** Installs every update this sigNIMA can have. */
  async updateAll(): Promise<void> {
    for (const row of this.rows) {
      if (row.standing.kind === "update") await this.install(row.protocol);
    }
  }

  /** Installs every protocol not installed that this sigNIMA can have, and every update. */
  async installAll(): Promise<void> {
    for (const row of this.rows) {
      if (row.standing.kind === "available" || row.standing.kind === "update") await this.install(row.protocol);
    }
  }

  /** Takes a protocol out; it stays out until installed again. */
  async remove(id: string): Promise<void> {
    this.busy = id;
    try {
      await invoke("addons_remove", { id });
      await this.load();
      await catalog.refresh();
    } catch (error) {
      this.problem = String(error);
    } finally {
      this.busy = null;
    }
  }
}

export const addons = new Addons();
