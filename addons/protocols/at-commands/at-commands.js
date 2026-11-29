// AT commands, to and from modems and radio modules (ESP8266 and ESP32
// AT firmware, SIMCom, Quectel and u-blox cellular modules, HC-05 and the
// rest), on top of UART: each line, a command or what came back, OK, ERROR
// with its +CME or +CMS code, unsolicited results, and the > prompt.
// Written as any decoder in your decoders folder is.

const FINALS = new Set(["OK", "ERROR", "NO CARRIER", "BUSY", "NO ANSWER", "NO DIALTONE", "SEND OK", "SEND FAIL", "CONNECT", "RING", "ready", "FAIL"]);

export default {
  id: "at-commands",
  name: "AT commands",
  version: "1.0.0",
  signima: "1.0.0",
  description: "AT commands to modems and modules on UART: commands, responses, OK and ERROR, and unsolicited results",
  on: "uart",
  options: {},
  rows: { commands: "Commands", responses: "Responses", errors: "Errors" },

  decode(s) {
    let line = null;
    const finish = () => {
      if (!line) return;
      const text = line.text.trim();
      if (text) {
        const kind = /^(AT|at|At|aT)/.test(text) ? "command" : text.startsWith(">") ? "prompt" : FINALS.has(text) || /^CONNECT\b/.test(text) ? "final" : text.startsWith("+") ? "result" : "text";
        if (kind === "command") {
          const name = text.slice(2).match(/^[+&%$#]?[A-Za-z0-9]*/)?.[0] ?? "";
          const form = text.endsWith("=?") ? "test" : text.endsWith("?") ? "read" : text.includes("=") ? "set" : "run";
          s.put(line.start, line.end, "commands", `${text}${name ? ` (${form})` : ""}`);
        } else {
          s.put(line.start, line.end, "responses", kind === "prompt" ? "> send data" : text);
          if (text === "ERROR" || /^\+CM[ES] ERROR/.test(text) || text === "SEND FAIL" || text === "FAIL") s.put(line.start, line.end, "errors", text);
        }
        s.out(line.start, line.end, { line: text, kind });
      }
      line = null;
    };

    for (const item of s.input) {
      const value = item.value;
      if (typeof value !== "number") continue;
      if (value === 13 || value === 10) {
        finish();
        continue;
      }
      const character = value >= 0x20 && value < 0x7f ? String.fromCharCode(value) : `\\x${value.toString(16).padStart(2, "0")}`;
      if (!line) line = { text: "", start: item.start, end: item.end };
      line.text += character;
      line.end = item.end;
      // The prompt has no line end after it: "> " waits for the data.
      if (line.text === "> ") finish();
    }
    finish();
  },
};
