// Folds terminal output for display: a minimal port of T3 0.1.13's appendTerminalOutput and
// terminalOutputSpans (packages/shared/src/terminalOutput.ts). Carriage returns, backspace,
// cursor moves and line/screen erases rewrite lines as a terminal would; SGR keeps the 16 ANSI
// colours and bold, dim, italic, underline and strike as fixed class names; every other escape
// is dropped. Only text nodes and spans with those class names reach the DOM.
(() => {
  "use strict";
  const ESC = "\x1b";
  // Only the last LIVE_LINES are cursor-addressable, as in T3 (terminalOutput.ts:43).
  const LIVE_LINES = 64;
  const MAX_PENDING_ESCAPE = 64;
  const MAX_SPANS = 2000;
  const STRING_SEQUENCE_INTRODUCERS = new Set(["]", "P", "X", "_", "^"]);
  const plainAttributes = () => ({fg:-1, bold:false, dim:false, italic:false, underline:false, strike:false});

  // Length of a complete escape sequence starting at `index`, or -1 if unfinished (terminalOutput.ts:372).
  function escapeLength(input, index) {
    const next = input[index + 1];
    if (next === undefined) return -1;
    if (next === ESC) return 1;
    if (next === "[") {
      for (let cursor = index + 2; cursor < input.length; cursor += 1) {
        const code = input.charCodeAt(cursor);
        if (code === 0x1b) return cursor - index;
        if (code === 0x18 || code === 0x1a) return cursor - index + 1;
        if (code >= 0x40 && code <= 0x7e) return cursor - index + 1;
        if (code >= 0x80) {
          if (code >= 0xd800 && code <= 0xdbff) {
            if (cursor + 1 >= input.length) return -1;
            const low = input.charCodeAt(cursor + 1);
            if (low >= 0xdc00 && low <= 0xdfff) return cursor - index + 2;
          }
          return cursor - index + 1;
        }
      }
      return -1;
    }
    if (STRING_SEQUENCE_INTRODUCERS.has(next)) {
      // OSC titles and links, DCS and the like: hidden until ST, BEL (OSC) or a newline.
      for (let cursor = index + 2; cursor < input.length; cursor += 1) {
        const c = input[cursor];
        if (next === "]" && c === "\x07") return cursor - index + 1;
        if (c === "\x18" || c === "\x1a") return cursor - index + 1;
        if (c === "\n") return cursor - index;
        if (c === ESC) {
          if (cursor + 1 >= input.length) return -1;
          return input[cursor + 1] === "\\" ? cursor - index + 2 : cursor - index;
        }
      }
      return -1;
    }
    let cursor = index + 1;
    while (cursor < input.length && input.charCodeAt(cursor) >= 0x20 && input.charCodeAt(cursor) <= 0x2f) cursor += 1;
    if (cursor >= input.length) return -1;
    const final = input.charCodeAt(cursor);
    if (cursor > index + 1 && (final < 0x30 || final > 0x7e)) return cursor - index;
    return cursor - index + 1;
  }

  // CSI parameters with colon sub-parameters flattened the way T3 reads them (terminalOutput.ts:435).
  function csiParams(params) {
    const numbers = [];
    for (const part of params.split(";")) {
      const sub = part.split(":").map(Number);
      const head = sub[0];
      if (sub.length === 1) { numbers.push(head); continue; }
      if (head !== 38 && head !== 48 && head !== 58) { numbers.push(head === 4 && sub[1] === 0 ? 24 : head); continue; }
      if (sub[1] === 2 && sub.length >= 6) sub.splice(2, 1);
      numbers.push(...sub.slice(0, sub[1] === 5 ? 3 : sub[1] === 2 ? 5 : 2));
    }
    return numbers;
  }

  function applySgr(a, params) {
    if (!params.length) params = [0];
    for (let index = 0; index < params.length;) {
      const code = params[index];
      if (code === 0 || Number.isNaN(code)) Object.assign(a, plainAttributes());
      else if (code === 1) a.bold = true;
      else if (code === 2) a.dim = true;
      else if (code === 3) a.italic = true;
      else if (code === 4) a.underline = true;
      else if (code === 9) a.strike = true;
      else if (code === 22) a.bold = a.dim = false;
      else if (code === 23) a.italic = false;
      else if (code === 24) a.underline = false;
      else if (code === 29) a.strike = false;
      else if (code >= 30 && code <= 37) a.fg = code - 30;
      else if (code >= 90 && code <= 97) a.fg = code - 82;
      else if (code === 39) a.fg = -1;
      else if (code === 38 || code === 48 || code === 58) {
        // 256-colour and RGB values: the 16-colour part of the 256 table keeps its colour,
        // anything else falls back to the default. Backgrounds are not drawn.
        const mode = params[index + 1];
        if (code === 38) a.fg = mode === 5 && params[index + 2] >= 0 && params[index + 2] < 16 ? params[index + 2] : -1;
        index += mode === 5 ? 3 : mode === 2 ? 5 : 2;
        continue;
      }
      index += 1;
    }
  }

  function penOf(a) {
    const parts = [];
    if (a.fg >= 0) parts.push("tc" + a.fg);
    if (a.bold) parts.push("tb");
    if (a.dim) parts.push("td");
    if (a.italic) parts.push("ti");
    if (a.underline) parts.push("tu");
    if (a.strike) parts.push("ts");
    return parts.join(" ");
  }

  class TerminalOutput {
    constructor({maxLines = 200, maxChars = 64 * 1024} = {}) {
      this.maxLines = maxLines;
      this.maxChars = maxChars;
      this.reset();
    }
    reset() {
      this.lines = [{text:"", pens:[]}];
      this.row = 0;
      this.col = 0;
      this.attributes = plainAttributes();
      this.pen = "";
      this.saved = null;
      this.pending = "";
      this.truncated = false;
    }
    // One subscribeCommandOutput frame, as client-runtime applyCommandOutputFrame (state/commandOutput.ts:25).
    apply(frame) {
      if (frame.kind === "replace") this.reset();
      this.truncated = this.truncated || frame.truncated === true;
      this.feed(frame.text);
    }
    liveStart() { return Math.max(0, this.lines.length - LIVE_LINES); }
    moveTo(row, col) {
      this.row = Math.max(this.liveStart(), Math.min(this.lines.length - 1, row));
      this.col = Math.max(0, Math.min(this.maxChars, col));
    }
    write(text) {
      const line = this.lines[this.row];
      let before = line.text;
      if (this.col > before.length) {
        line.pens = line.pens.concat(new Array(this.col - before.length).fill(""));
        before += " ".repeat(this.col - before.length);
      }
      line.text = before.slice(0, this.col) + text + before.slice(this.col + text.length);
      line.pens = line.pens.slice(0, this.col).concat(new Array(text.length).fill(this.pen),
        line.pens.slice(this.col + text.length));
      this.col += text.length;
      if (line.text.length > this.maxChars) {
        const cut = line.text.length - this.maxChars;
        line.text = line.text.slice(cut);
        line.pens.splice(0, cut);
        this.col = Math.max(0, this.col - cut);
        this.truncated = true;
      }
    }
    newline() {
      this.row += 1;
      this.col = 0;
      if (this.row === this.lines.length) this.lines.push({text:"", pens:[]});
    }
    erase(line, mode) {
      if (mode === 2) { line.text = ""; line.pens = []; return; }
      if (mode === 1) {
        const end = Math.min(line.text.length, this.col + 1);
        line.text = " ".repeat(end) + line.text.slice(end);
        line.pens.fill("", 0, end);
        return;
      }
      line.text = line.text.slice(0, this.col);
      line.pens.length = line.text.length;
    }
    csi(params, final) {
      if (!/^[\d;:]*$/.test(params) || (final !== "m" && params.includes(":"))) return;
      const numbers = params === "" ? [] : csiParams(params);
      if (final === "m") {
        applySgr(this.attributes, numbers);
        this.pen = penOf(this.attributes);
        return;
      }
      const count = Math.max(1, numbers[0] || 1);
      const top = this.liveStart();
      switch (final) {
        case "A": return this.moveTo(this.row - count, this.col);
        case "B": return this.moveTo(this.row + count, this.col);
        case "C": return this.moveTo(this.row, this.col + count);
        case "D": return this.moveTo(this.row, this.col - count);
        case "E": return this.moveTo(this.row + count, 0);
        case "F": return this.moveTo(this.row - count, 0);
        case "G": return this.moveTo(this.row, count - 1);
        case "H": case "f": return this.moveTo(top + count - 1, Math.max(1, numbers[1] || 1) - 1);
        case "K": return this.erase(this.lines[this.row], numbers[0] ?? 0);
        case "J": {
          const mode = numbers[0] ?? 0;
          if (mode === 0) {
            this.erase(this.lines[this.row], 0);
            this.lines.length = this.row + 1;
          } else if (mode === 1) {
            for (let row = top; row < this.row; row += 1) this.lines[row] = {text:"", pens:[]};
            this.erase(this.lines[this.row], 1);
          } else if (mode === 2) {
            this.lines.length = top;
            this.lines.push({text:"", pens:[]});
            this.row = top;
            this.col = 0;
          } else if (mode === 3 && top > 0) {
            // Scrollback cleared.
            this.lines.splice(0, top);
            this.row -= top;
            if (this.saved) this.saved.row = Math.max(0, this.saved.row - top);
            this.truncated = true;
          }
          return;
        }
        case "s": this.saved = {row:this.row, col:this.col}; return;
        case "u": if (this.saved) this.moveTo(this.saved.row, this.saved.col); return;
      }
    }
    escape(sequence) {
      if (sequence[1] === "[") {
        // Controls inside a CSI still act, and stay out of its parameters.
        const clean = sequence.replace(/[\x07\b\n\r]/g, (c) => { this.control(c.charCodeAt(0)); return ""; });
        this.csi(clean.slice(2, -1), clean.at(-1));
      } else if (sequence === ESC + "7") {
        this.saved = {row:this.row, col:this.col, attributes:{...this.attributes}};
      } else if (sequence === ESC + "8") {
        if (this.saved) {
          this.moveTo(this.saved.row, this.saved.col);
          if (this.saved.attributes) { this.attributes = {...this.saved.attributes}; this.pen = penOf(this.attributes); }
        }
      } else if (sequence === ESC + "M") {
        this.moveTo(this.row - 1, this.col);
      }
    }
    control(code) {
      if (code === 0x0a) this.newline();
      else if (code === 0x0d) this.col = 0;
      else if (code === 0x08) this.col = Math.max(0, this.col - 1);
    }
    feed(chunk) {
      const input = this.pending + chunk;
      this.pending = "";
      let printable = 0;
      const flush = (end) => { if (end > printable) this.write(input.slice(printable, end)); };
      for (let index = 0; index < input.length; index += 1) {
        const code = input.charCodeAt(index);
        if (code === 0x09 || (code >= 0x20 && code !== 0x7f && (code < 0x80 || code > 0x9f))) continue;
        flush(index);
        printable = index + 1;
        if (code !== 0x1b) { this.control(code); continue; }
        const length = escapeLength(input, index);
        if (length === -1) {
          const sequence = input.slice(index);
          if (sequence.length <= MAX_PENDING_ESCAPE) this.pending = sequence;
          // Keep a long string sequence's introducer so its payload stays hidden until it ends.
          else if (STRING_SEQUENCE_INTRODUCERS.has(sequence[1])) this.pending = sequence.slice(0, 2) + (sequence.endsWith(ESC) ? ESC : "");
          printable = input.length;
          break;
        }
        this.escape(input.slice(index, index + length));
        index += length - 1;
        printable = index + 1;
      }
      const last = input.charCodeAt(input.length - 1);
      if (printable < input.length && last >= 0xd800 && last <= 0xdbff) {
        flush(input.length - 1);
        this.pending = input.slice(-1);
      } else flush(input.length);
      this.bound();
    }
    // Keep the newest lines and characters; earlier output is marked as not shown.
    bound() {
      let excess = this.lines.length - this.maxLines;
      let chars = this.lines.reduce((total, line) => total + line.text.length + 1, 0);
      let drop = 0;
      while (drop < this.row && (drop < excess || chars > this.maxChars)) {
        chars -= this.lines[drop].text.length + 1;
        drop += 1;
      }
      if (!drop) return;
      this.lines.splice(0, drop);
      this.row -= drop;
      if (this.saved) this.saved.row = Math.max(0, this.saved.row - drop);
      this.truncated = true;
    }
    plainText() {
      return this.lines.map((line) => line.text).join("\n");
    }
  }

  // Replaces `node`'s children with the folded output as text nodes and class-only spans.
  function render(node, term, notice) {
    const fragment = document.createDocumentFragment();
    if (term.truncated && notice) {
      const note = document.createElement("span");
      note.className = "term-notice";
      note.textContent = notice + "\n";
      fragment.append(note);
    }
    let spans = 0;
    let plain = "";
    const flushPlain = () => { if (plain) { fragment.append(document.createTextNode(plain)); plain = ""; } };
    term.lines.forEach((line, row) => {
      if (row) plain += "\n";
      let start = 0;
      for (let i = 1; i <= line.text.length; i += 1) {
        if (i < line.text.length && line.pens[i] === line.pens[start]) continue;
        const text = line.text.slice(start, i);
        const pen = line.pens[start];
        if (!pen || spans >= MAX_SPANS) plain += text;
        else {
          flushPlain();
          const span = document.createElement("span");
          span.className = pen;
          span.textContent = text;
          fragment.append(span);
          spans += 1;
        }
        start = i;
      }
    });
    flushPlain();
    node.replaceChildren(fragment);
  }

  const api = {
    create: (options) => new TerminalOutput(options),
    render,
    // Folds a complete output string, for a finished command's on-demand detail.
    fold(text, options) {
      const term = new TerminalOutput(options);
      term.feed(text);
      return term;
    },
  };
  globalThis.PanelTerminal = api;
})();
