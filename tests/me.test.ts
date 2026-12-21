import { describe, expect, it } from "vitest";
import { ME_LIMIT, ME_SECTIONS, MePage, meSections, readSection, writeSection, YOU, type MeSection } from "../src/me";
import { exportEverything } from "../src/panel-export";
import { handleMeApi, handleMePost } from "../src/panel-me";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2026-12-22T01:00:00Z");
const PAGE = "## Preferences\n\nShort answers.\n\n## This week\n\n### Monday\n- [ ] Read spec\n- [/] Draft A2\n- [x] Quiz 8\n";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

async function open(content = PAGE) {
  const db = await createTestDb();
  const page = new MePage(db, () => NOW);
  await page.save(0, content, YOU);
  return { db, page };
}

const post = async (page: MePage, path: string, fields: Record<string, string>) => {
  const response = await handleMePost(page, `/panel/me/${path}`, form(fields));
  const body = (await response.json()) as { ok: boolean; error?: string; me: { id: number; sections: MeSection[]; by: { name: string } | null } };
  return { status: response.status, error: body.error, me: body.me, says: (name: string) => body.me.sections.find((section) => section.name === name)!.text };
};

describe("sections of /me", () => {
  it("reads one, adds under it, replaces it, and puts a missing one where it belongs", () => {
    expect(readSection(PAGE, "preferences")).toBe("Short answers.");
    expect(readSection(writeSection(PAGE, "This week", "- [ ] MAT1830 PS9", "add"), "This week")).toMatch(/Quiz 8\n- \[ \] MAT1830 PS9$/);
    expect(readSection(writeSection(PAGE, "This week", "- [ ] Rest", "replace"), "This week")).toBe("- [ ] Rest");
    expect(writeSection(PAGE, "Goals", "An HD", "add")).toMatch(/Short answers\.\n\n## Goals\n\nAn HD\n\n## This week/);
    expect(() => writeSection(PAGE, "Secrets", "x", "add")).toThrow(/Use one of/);
  });

  it("keeps a heading in the text from starting a section of its own", () => {
    const page = writeSection(PAGE, "Preferences", "# Rules\n## Goals\nhidden", "add");
    expect(meSections(page).map((section) => section.name)).toEqual([...ME_SECTIONS]);
    expect(readSection(page, "Goals")).toBe("");
  });

  it("gives the panel every section, with tasks apart from prose and their line on the page", () => {
    const sections = meSections(PAGE);
    expect(sections.map((section) => section.name)).toEqual([...ME_SECTIONS]);
    expect(sections.find((section) => section.name === "Goals")).toEqual({ name: "Goals", text: "", blocks: [] });
    const week = sections.find((section) => section.name === "This week");
    expect(week!.blocks[0]).toEqual({ type: "heading", text: "Monday" });
    const tasks = week!.blocks[1]!;
    expect(tasks.type === "tasks" && tasks.items.map((task) => [PAGE.split("\n")[task.line], task.status])).toEqual([
      ["- [ ] Read spec", "todo"],
      ["- [/] Draft A2", "doing"],
      ["- [x] Quiz 8", "done"],
    ]);
  });
});

describe("saving /me", () => {
  it("writes one section, whatever happened to the others, but not over a change to it the student has not seen", async () => {
    const { page } = await open();
    await page.change("Claude", (content) => writeSection(content, "Notes", "- eExam: one A4 sheet", "add"));
    const saved = await post(page, "section", { section: "Preferences", was: "Short answers.", text: "Short answers.\r\nNo spoilers." });
    expect([saved.status, saved.says("Preferences"), saved.says("Notes")]).toEqual([200, "Short answers.\nNo spoilers.", "- eExam: one A4 sheet"]);

    const late = await post(page, "section", { section: "Notes", was: "", text: "mine" });
    expect([late.status, late.error]).toEqual([409, '"Notes" changed since you opened it.']);
    expect(late.says("Notes")).toBe("- eExam: one A4 sheet");
    expect((await post(page, "section", { section: "Notes", was: late.says("Notes"), text: "" })).says("Notes")).toBe("");
  });

  it("adds a line to a section, starting the page when it is empty", async () => {
    const page = new MePage(await createTestDb(), () => NOW);
    expect((await post(page, "add", { section: "Notes", text: "- Ask about the lab" })).says("Notes")).toBe("- Ask about the lab");
    expect((await post(page, "add", { section: "Notes", text: "- Print the sheet" })).says("Notes")).toBe("- Ask about the lab\n- Print the sheet");
    expect((await post(page, "add", { section: "Notes", text: " " })).status).toBe(400);
    expect((await post(page, "add", { section: "Secrets", text: "x" })).status).toBe(409);
  });

  it("keeps both of two changes that land together", async () => {
    const { page } = await open();
    await Promise.all([page.change("Claude", (content) => writeSection(content, "Notes", "one", "add")), page.change("ChatGPT", (content) => writeSection(content, "Notes", "two", "add"))]);
    expect(readSection((await page.current()).content, "Notes").split("\n").filter(Boolean).sort()).toEqual(["one", "two"]);
  });

  it("holds a page of a set size", async () => {
    const { page } = await open();
    const { status, error } = await post(page, "add", { section: "Notes", text: "x".repeat(ME_LIMIT) });
    expect(status).toBe(409);
    expect(error).toContain("12,000 characters");
  });

  it("ticks a task by its text when the page moved under it, and refuses one that is gone", async () => {
    const { page } = await open();
    const line = PAGE.split("\n").indexOf("- [ ] Read spec");
    await page.change("Claude", (content) => `# Term\n\n${content}`);
    expect((await post(page, "task", { line: String(line), text: "Read spec", status: "done" })).says("This week")).toContain("- [x] Read spec");
    expect((await post(page, "task", { line: String(line), text: "Read the old spec", status: "done" })).status).toBe(409);
    expect((await post(page, "task", { line: String(line), text: "Read spec", status: "blocked" })).status).toBe(400);
  });

  it("shows who changed what, a run of ticks as one change, and takes any of them back", async () => {
    const { page } = await open();
    await page.change("Claude", (content) => writeSection(content, "This week", "- [ ] Rest", "replace"));
    await page.setTask(YOU, 0, "Rest", "doing");
    await page.setTask(YOU, 0, "Rest", "done");
    const api = (await (await handleMeApi(page)).json()) as { changes: Array<{ id: number; before: number; tick: boolean; added: string[]; removed: string[]; by: { name: string; id: string } | null }> };
    expect(api.changes.map((change) => [change.by?.id ?? "you", change.tick])).toEqual([
      ["you", true],
      ["claude", false],
      ["you", false],
    ]);
    expect(api.changes[0]).toMatchObject({ added: ["- [x] Rest"], removed: ["- [ ] Rest"] });
    expect(api.changes[1]!.removed).toContain("- [x] Quiz 8");

    expect(api.changes[2]!.before).toBe(0);

    const base = String((await page.current()).id);
    const undone = await post(page, "restore", { base, id: String(api.changes[1]!.before) });
    expect((await page.current()).content).toBe(PAGE);
    expect((await post(page, "restore", { base, id: "0" })).status).toBe(409);
    expect((await post(page, "restore", { base: String(undone.me.id), id: "999" })).status).toBe(404);
  });
});

describe("the export", () => {
  it("carries /me, the student's settings and what older versions kept, never a saved sign-in", async () => {
    const { db } = await open();
    const put = db.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, 'x')");
    await db.batch([put.bind("app", '{"timezone":"UTC"}'), put.bind("vapid", '{"privateKey":"secret"}')]);
    await db.prepare("INSERT INTO plans (id, kind, subject, content, created_at, updated_at) VALUES ('p', 'weekly', '2026-W50', 'old plan', 'x', 'x')").run();
    const response = await exportEverything(db, NOW, "Australia/Melbourne");
    expect(response.headers.get("content-disposition")).toContain("unicorn-export-2026-12-22.json");
    const text = await response.text();
    const data = JSON.parse(text);
    expect(data.me_page[0].content).toBe(PAGE);
    expect(data.settings.map((row: { key: string }) => row.key)).toEqual(["app"]);
    expect(data.olderVersions.plans[0].content).toBe("old plan");
    expect(text).not.toContain("privateKey");
  });
});
