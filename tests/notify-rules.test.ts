import { describe, expect, it } from "vitest";
import { composeNotification, inQuietHours, landingPath, reminderKey, renderNotification, type ComposeInput, type DeadlineInput } from "../src/notify/rules";
import { DEFAULT_PREFS } from "../src/notify/store";
import { assertPublicHttpsUrl, ChannelConfigError, validateDiscord, validateNtfy, validateTelegram } from "../src/notify/channels";

const NOW = new Date("2026-12-02T00:00:00Z"); // 11:00 in Melbourne
const ZONE = "Australia/Melbourne";

function base(overrides: Partial<ComposeInput> = {}): ComposeInput {
  return { changes: [], deadlines: [], sync: [], prefs: { ...DEFAULT_PREFS }, marks: new Set(), importedSources: new Set(), now: NOW, timeZone: ZONE, ...overrides };
}

function deadline(id: string, hoursAhead: number, extra: Partial<DeadlineInput> = {}): DeadlineInput {
  return { source: "campus-moodle", itemId: id, kind: "assessment", title: `Assignment ${id}`, course: "FIT2004", dueAt: new Date(NOW.getTime() + hoursAhead * 3_600_000).toISOString(), handedIn: false, ...extra };
}

describe("composeNotification", () => {
  it("says nothing when nothing happened", () => {
    expect(composeNotification(base())).toEqual({ lines: [], marks: [] });
  });

  it("announces a new deadline, a moved deadline, a grade and a staff post", () => {
    const due = deadline("1", 24 * 9);
    const result = composeNotification(
      base({
        deadlines: [due],
        changes: [
          { seq: 1, type: "item.added", source: "campus-moodle", itemId: "1", kind: "assessment", title: "Assignment 1", course: "FIT2004", before: null, after: null },
          { seq: 2, type: "deadline.changed", source: "campus-moodle", itemId: "2", kind: "assessment", title: "Quiz 3", course: "FIT2004", before: "2026-12-05T12:59:00.000Z", after: "2026-12-08T12:59:00.000Z" },
          { seq: 3, type: "grade.changed", source: "campus-moodle", itemId: "g", kind: "grade", title: "Lab 2", course: "FIT2004", before: "", after: "85.00 (HD)" },
          { seq: 4, type: "notice.posted", source: "campus-ed", itemId: "t", kind: "thread", title: "A2 spec clarified", course: "FIT2004", before: null, after: null },
          { seq: 5, type: "content.changed", source: "campus-ed", itemId: "t", kind: "thread", title: "A2 spec clarified", course: "FIT2004", before: "a", after: "b" },
        ],
      }),
    );
    expect(result.lines.map((line) => line.text)).toEqual([
      "Deadline moved: FIT2004 Quiz 3, Sat, 5 Dec, 11:59 pm → Tue, 8 Dec, 11:59 pm",
      `New: FIT2004 Assignment 1, due Fri, 11 Dec, 11:00 am`,
      "Grade released: FIT2004 Lab 2, 85.00 (HD)",
      "Staff post: FIT2004 A2 spec clarified",
    ]);
  });

  it("treats a source's first sync as an import, not news", () => {
    const result = composeNotification(
      base({
        deadlines: [deadline("1", 200)],
        importedSources: new Set(["campus-moodle"]),
        changes: [{ seq: 1, type: "item.added", source: "campus-moodle", itemId: "1", kind: "assessment", title: "Assignment 1", course: "FIT2004", before: null, after: null }],
      }),
    );
    expect(result.lines).toEqual([]);
  });

  it("reminds once per threshold, at the tightest one crossed, and skips handed-in work", () => {
    const soon = deadline("1", 20);
    const done = deadline("2", 20, { handedIn: true });
    const first = composeNotification(base({ deadlines: [soon, done] }));
    expect(first.lines.map((line) => line.text)).toEqual(["Due in 20 hours: FIT2004 Assignment 1 (Thu, 3 Dec, 7:00 am)"]);
    expect(first.marks).toEqual([reminderKey(soon, 48), reminderKey(soon, 24)]);

    const again = composeNotification(base({ deadlines: [soon, done], marks: new Set(first.marks) }));
    expect(again.lines).toEqual([]);

    // Moved: a new due time is a new key, so reminders start over.
    const moved = { ...soon, dueAt: new Date(NOW.getTime() + 30 * 3_600_000).toISOString() };
    expect(composeNotification(base({ deadlines: [moved], marks: new Set(first.marks) })).lines).toHaveLength(1);
  });

  it("respects the switches", () => {
    const prefs = { ...DEFAULT_PREFS, notice: false, remindHours: [] };
    const result = composeNotification(
      base({
        prefs,
        deadlines: [deadline("1", 5)],
        changes: [{ seq: 1, type: "notice.posted", source: "campus-ed", itemId: "t", kind: "thread", title: "Hi", course: null, before: null, after: null }],
      }),
    );
    expect(result.lines).toEqual([]);
  });

  it("passes on a judged requirement change only when switched on, as a model's reading", () => {
    const judgedChanges = [{ source: "campus-ed", itemId: "thread:13", title: "Assignment 2: clarification", course: "FIT2004", observedAt: "2026-12-01T00:00:00.000Z" }];
    expect(composeNotification(base({ judgedChanges })).lines).toEqual([]);
    const on = composeNotification(base({ judgedChanges, prefs: { ...DEFAULT_PREFS, staffChange: true } }));
    expect(on.lines).toEqual([{ kind: "changed", text: "Requirement changed, by Gemini's reading: FIT2004 Assignment 2: clarification. Check the staff post." }]);
    expect(on.marks).toEqual(["changed:campus-ed:thread:13:2026-12-01T00:00:00.000Z"]);
    expect(composeNotification(base({ judgedChanges, prefs: { ...DEFAULT_PREFS, staffChange: true }, marks: new Set(on.marks) })).lines).toEqual([]);
  });

  it("reports a source when it starts failing, not every hour after", () => {
    const failing = composeNotification(base({ sync: [{ plugin: "campus-moodle", error: "pull:unauthorized", previousError: null }] }));
    expect(failing.lines.map((line) => line.text)).toEqual(["Moodle stopped syncing (sign-in expired). Open Sources to fix it."]);
    const still = composeNotification(base({ sync: [{ plugin: "campus-moodle", error: "pull:unauthorized", previousError: "pull:unauthorized" }] }));
    expect(still.lines).toEqual([]);
  });
});

describe("renderNotification", () => {
  it("makes a single line its own title", () => {
    expect(renderNotification([{ kind: "grade", text: "Grade released: FIT2004 Lab 2, 85" }])).toEqual({ title: "Grade released", body: "FIT2004 Lab 2, 85" });
  });

  it("counts several lines and caps the body", () => {
    const lines = Array.from({ length: 15 }, (_, index) => ({ kind: "notice" as const, text: `Staff post: ${index}` }));
    const rendered = renderNotification(lines);
    expect(rendered.title).toBe("15 staff posts");
    expect(rendered.body.split("\n")).toHaveLength(13);
    expect(rendered.body).toContain("…and 3 more in the panel.");
    expect(landingPath(lines)).toBe("/panel/changes");
    expect(landingPath([{ kind: "reminder", text: "x" }])).toBe("/panel/due");
  });
});

describe("inQuietHours", () => {
  it("handles a window across midnight in the user's timezone", () => {
    const prefs = { quietStart: 23, quietEnd: 8 };
    expect(inQuietHours(prefs, new Date("2026-12-02T13:30:00Z"), ZONE)).toBe(true); // 00:30
    expect(inQuietHours(prefs, new Date("2026-12-01T21:00:00Z"), ZONE)).toBe(false); // 08:00: the window has ended
    expect(inQuietHours(prefs, new Date("2026-12-01T20:59:00Z"), ZONE)).toBe(true); // 07:59
    expect(inQuietHours(prefs, new Date("2026-12-02T00:00:00Z"), ZONE)).toBe(false); // 11:00
    expect(inQuietHours({ quietStart: null, quietEnd: null }, new Date("2026-12-02T13:30:00Z"), ZONE)).toBe(false);
  });
});

describe("channel validation", () => {
  it("rejects private and non-https URLs, so the hosted server can't be pointed at itself", () => {
    for (const bad of ["http://ntfy.sh", "https://localhost", "https://127.0.0.1", "https://10.0.0.5", "https://192.168.1.2", "https://[::1]", "https://169.254.169.254", "https://user:pw@ntfy.sh"]) {
      expect(() => assertPublicHttpsUrl(bad, "URL")).toThrow(ChannelConfigError);
    }
    expect(assertPublicHttpsUrl("https://ntfy.example.com", "URL").host).toBe("ntfy.example.com");
  });

  it("asks for a hard-to-guess ntfy topic and a real Discord webhook", () => {
    expect(() => validateNtfy({ topic: "alerts" })).toThrow(ChannelConfigError);
    expect(validateNtfy({ topic: "unicorn-8f3k2m9q1x" })).toEqual({ server: "https://ntfy.sh", topic: "unicorn-8f3k2m9q1x" });
    expect(() => validateDiscord({ webhookUrl: "https://example.com/api/webhooks/1/x" })).toThrow(ChannelConfigError);
    expect(validateDiscord({ webhookUrl: "https://discord.com/api/webhooks/1/abc" }).webhookUrl).toBe("https://discord.com/api/webhooks/1/abc");
    expect(() => validateTelegram({ botToken: "nope", chatId: "1" })).toThrow(ChannelConfigError);
  });
});
