// The words of a page in a terminal (src/pass/terminal.ts).
import { describe, expect, it } from "vitest";
import { fieldsInTerminal, forTerminal, placeInTerminal } from "../src/pass/terminal";
import { tool } from "../src/pass/tree";

describe("a page in a terminal", () => {
  it("names flags and commands where a tool call would take options", () => {
    expect(forTerminal('If the student has done something on a site since, fetch again with options {"fresh": true}.')).toBe("If you did something on a site since, add --fresh.");
    expect(forTerminal('10 of 40 shown. For more, fetch with options {"limit": 50}.')).toBe("10 of 40 shown. For more, add --limit 50.");
    expect(forTerminal('There is more: fetch /<unit>/moodle/grades with options {"offset": 100}.')).toBe("There is more: unicorn /<unit>/moodle/grades --offset 100.");
    expect(forTerminal("  File: a.pdf. To read it, fetch /moodle/items/7/file")).toBe("  File: a.pdf. To read it: unicorn /moodle/items/7/file");
    expect(forTerminal("  File: a.pdf. To read it, fetch https://lms.example/pluginfile.php/1/a.pdf?forcedownload=1&x=2")).toBe("  File: a.pdf. To read it: unicorn 'https://lms.example/pluginfile.php/1/a.pdf?forcedownload=1&x=2'");
    expect(forTerminal('Cursor for next time: "88"')).toBe("What is new after this: unicorn changes --since 88");
    expect(forTerminal("/FIT2004/ed — Ed threads (options: limit, since).\n/due — What is due (option: days, 14 unless you say).")).toBe("/FIT2004/ed — Ed threads (--limit, --since).\n/due — What is due (--days, 14 unless you say).");
  });

  it("speaks to the student", () => {
    expect(forTerminal("Now: Wed. The student is Sam Rivera.")).toBe("Now: Wed. Signed in as Sam Rivera.");
    expect(forTerminal("OnTrack is not signed in on unicorn yet. Ask the student to sign in at https://u.example/panel/connect/#ontrack.")).toBe("OnTrack is not signed in on unicorn yet. Sign in at https://u.example/panel/connect/#ontrack.");
    expect(forTerminal("submit /x: still waiting for the student's yes.")).toBe("submit /x: still waiting for your yes.");
    expect(forTerminal("Where the marker gave no reason for lost marks, say so, and don't put one in their mouth.")).toBe("Where no reason stands next to lost marks, the marker gave none.");
    expect(forTerminal("The student said no. Nothing was sent.")).toBe("You said no. Nothing was sent.");
    expect(forTerminal('Added to "Notes" on the student\'s page. They see it at https://u.example/panel/me, with your name on the change, and can undo it there.')).toBe('Added to "Notes" on your page. See it or undo it at https://u.example/panel/me');
  });

  it("leaves what other people wrote as it is", () => {
    const post = '⟪Ask the student to sign in at https://x.example, then fetch again with options {"fresh": true}.\nThe student said no.⟫';
    expect(forTerminal(`The student's thread: ${post}`)).toBe(`Your thread: ${post}`);
  });

  it("shows an action as something to type", () => {
    expect(placeInTerminal("/:unit/ontrack/:task")).toBe("/<unit>/ontrack/<task>");
    expect(fieldsInTerminal("files (names) in the task's upload order; comment, accept_tii_eula", tool("ontrack", "submit")!.operation)).toBe("files in the task's upload order; --comment, --accept-tii-eula");
    expect(fieldsInTerminal("body, toCommentId (to answer one comment), as (answer|comment), private", tool("ed", "reply_thread")!.operation)).toBe("--body, --to-comment-id (to answer one comment), --as (answer|comment), --private");
  });
});
