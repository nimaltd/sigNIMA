// The kinds of tab that File > New tab and the + button open: one list, so
// both offer the same, in the same words and order.

import { keys } from "./shortcuts";

/** Where a tab's capture comes from: the same names as `TabKind` in signima-core's workspace.rs. */
export type TabKind = "device" | "file";

export type NewTab = {
  kind: TabKind;
  label: string;
  /** What it is for, under the label in the + menu. */
  detail: string;
  shortcut?: string;
  /** The roadmap phase that brings it; until then the tab says what it will do. */
  phase: number;
};

/** The name a new capture tab gets, with a number after it when it is taken. */
export const CAPTURE_NAME = "Capture";

/** The name a capture file's tab gets until a file is picked. */
export const FILE_NAME = "Capture file";

export const NEW_TABS: NewTab[] = [
  {
    kind: "device",
    label: CAPTURE_NAME,
    detail: "From a logic analyzer: FX2 boards, SUMP devices, or any sigrok-cli supports",
    shortcut: keys("Ctrl+Shift+N", "Cmd+N"),
    phase: 4,
  },
  {
    kind: "file",
    label: "Open capture file",
    detail: "sigrok's .sr, VCD, CSV or Saleae's binary export",
    shortcut: keys("Ctrl+O", "Cmd+O"),
    phase: 1,
  },
];
