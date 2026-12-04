// OSC 52 copies from the studio. The terminal's built-in core ignores
// them, so the page reads them from the output on their way to it.

const START = "\x1b]52;";
const MAX_PENDING = 1 << 20;

// Feed it the decoded output. It calls onCopy with each copied text.
export function createOsc52Reader(onCopy) {
  let pending = "";
  return (text) => {
    let data = pending + text;
    pending = "";
    for (let at = data.indexOf(START); at !== -1; at = data.indexOf(START)) {
      const body = at + START.length;
      const bell = data.indexOf("\x07", body);
      const st = data.indexOf("\x1b\\", body);
      const end = bell === -1 ? st : st === -1 ? bell : Math.min(bell, st);
      if (end === -1) {
        if (data.length - at <= MAX_PENDING) pending = data.slice(at);
        return;
      }
      const payload = data.slice(body, end);
      const base64 = payload.slice(payload.indexOf(";") + 1);
      try {
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
        onCopy(new TextDecoder().decode(bytes));
      } catch {}
      data = data.slice(end + 1);
    }
  };
}
