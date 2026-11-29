// Every decoder there is: the protocols installed from sigNIMA-addon, and
// those in the user's decoders folder, read again whenever the folder changes,
// or a protocol is installed or taken out. A file in the folder with the same
// id as an installed protocol takes its place.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { DecoderInfo, Inspected } from "./messages";

export type DecoderMeta = DecoderInfo & {
  /** Its file's name. */
  file: string;
  /** Whether it is a protocol installed from sigNIMA-addon, not a file of the user's own. */
  addon: boolean;
  code: string;
  /** For an installed protocol a file of the user's folder took the place of. */
  replaced?: boolean;
};

/** A file in the folder that is not a decoder, and why. */
export type Broken = { file: string; problem: string };

type FolderFile = { file: string; path: string; text: string };

/** Asks a Worker of its own what each file is, and stops it after `seconds`. */
export function inspect(files: { key: string; code: string; file: string }[], seconds = 10): Promise<Inspected[]> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    const timer = setTimeout(() => {
      worker.terminate();
      resolve(files.map((file) => ({ key: file.key, problem: `it took more than ${seconds} s to load` })));
    }, seconds * 1000);
    worker.onmessage = (event: MessageEvent<{ files: Inspected[] }>) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(event.data.files);
    };
    worker.onerror = (event) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(files.map((file) => ({ key: file.key, problem: event.message || "the decoders could not be loaded" })));
    };
    worker.postMessage({ kind: "inspect", files });
  });
}

class Catalog {
  decoders: DecoderMeta[] = $state([]);
  broken: Broken[] = $state([]);
  folder = $state("");
  /** Goes up each time the decoders are read again, so tabs decode again. */
  version = $state(0);
  private started = false;
  private again: ReturnType<typeof setTimeout> | undefined;

  find(id: string): DecoderMeta | undefined {
    return this.decoders.find((decoder) => decoder.id === id);
  }

  /** Reads the decoders now, and again a moment after each change to the folder. */
  start(): void {
    if (this.started) return;
    this.started = true;
    void this.refresh();
    void listen("decoders-changed", () => {
      // An editor writes a file in several steps: read it once they are done.
      clearTimeout(this.again);
      this.again = setTimeout(() => void this.refresh(), 300);
    });
  }

  async refresh(): Promise<void> {
    let folderFiles: FolderFile[] = [];
    let addonFiles: FolderFile[] = [];
    try {
      addonFiles = await invoke<FolderFile[]>("addons_files");
      this.folder = await invoke<string>("decoders_folder");
      folderFiles = await invoke<FolderFile[]>("decoders_list");
    } catch (error) {
      this.broken = [{ file: this.folder || "decoders folder", problem: String(error) }];
    }
    const all = [
      ...addonFiles.map((entry) => ({ file: entry.file, code: entry.text, addon: true })),
      ...folderFiles.map((entry) => ({ file: entry.file, code: entry.text, addon: false })),
    ];
    const inspected = await inspect(all.map((entry, index) => ({ key: String(index), code: entry.code, file: entry.file })));
    const decoders: DecoderMeta[] = [];
    const broken: Broken[] = [];
    inspected.forEach((result, index) => {
      const entry = all[index];
      if (!result.meta) {
        broken.push({ file: entry.file, problem: result.problem ?? "it is not a decoder" });
        return;
      }
      const meta: DecoderMeta = { ...result.meta, file: entry.file, addon: entry.addon, code: entry.code };
      const taken = decoders.findIndex((decoder) => decoder.id === meta.id);
      if (taken < 0) {
        decoders.push(meta);
      } else if (decoders[taken].addon && !meta.addon) {
        decoders[taken] = { ...meta, replaced: true };
      } else {
        broken.push({ file: entry.file, problem: `its id, ${meta.id}, is ${decoders[taken].file}'s already` });
      }
    });
    this.decoders = decoders;
    this.broken = broken;
    this.version++;
  }
}

export const catalog = new Catalog();
