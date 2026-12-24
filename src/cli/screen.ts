// Text from unicorn on its way to a terminal. The words are the same for a person and an agent;
// a person's terminal also gets a little weight on headings and paths.

import { styleText } from "node:util";

/**
 * Pages quote what other people wrote. A terminal acts on control characters, so a post could
 * otherwise move the cursor, change the window title or hide what stands next to it.
 */
export function plain(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\r\n?/g, "\n").replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b\[[0-?]*[ -/]*[@-~]|[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "");
}

export function styled(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      if (/^#{1,4} /.test(line)) return styleText("bold", line.replace(/^#+ /, ""));
      return line.replace(/(^|\s)(\/[A-Za-z0-9][^\s]*)/g, (_all, before: string, path: string) => `${before}${styleText("cyan", path)}`).replace(/[⟪⟫]/g, (mark) => styleText("dim", mark));
    })
    .join("\n");
}
