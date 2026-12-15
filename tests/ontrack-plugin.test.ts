import { describe, expect, it, vi } from "vitest";
import { fakeOnTrackFetch, ONTRACK_BASE } from "../evals/compare/fake-ontrack";
import { generateWorld, mel } from "../evals/compare/semester";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { Kernel } from "../src/kernel/kernel";
import { HttpStatusError } from "../src/plugins/http-error";
import { OnTrackPlugin } from "../src/plugins/campus/ontrack-plugin";
import { createTestDb } from "./support/sqlite-d1";

describe("OnTrackPlugin.pull", () => {
  it("parses units, tasks, dates, statuses, and feedback from the fake OnTrack API", async () => {
    const world = generateWorld();
    const seenHeaders: Array<{ url: string; method: string; username: string | null; token: string | null; redirect: string | undefined }> = [];
    const baseFetch = fakeOnTrackFetch(world, { at: () => mel("2026-04-22 09:00") });
    const fetcher: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      seenHeaders.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        method: (init?.method ?? "GET").toUpperCase(),
        username: headers.get("Username"),
        token: headers.get("Auth-Token"),
        redirect: init?.redirect,
      });
      return baseFetch(input, init);
    };

    const plugin = new OnTrackPlugin({
      baseUrl: ONTRACK_BASE,
      username: "srivera",
      token: "ontrack-secret",
      fetch: fetcher,
      now: () => new Date(mel("2026-04-22 09:00")),
    });

    const items = await plugin.pull();

    expect(plugin.complete()).toEqual(["course", "task"]);
    expect(seenHeaders.length).toBeGreaterThan(0);
    for (const req of seenHeaders) {
      expect(req.method).toBe("GET");
      expect(req.username).toBe("srivera");
      expect(req.token).toBe("ontrack-secret");
      expect(req.redirect).toBe("manual");
    }

    const courses = items.filter((item) => item.kind === "course");
    const tasks = items.filter((item) => item.kind === "task");
    expect(courses).toHaveLength(1);
    expect(tasks).toHaveLength(9);

    expect(courses[0]).toMatchObject({
      id: "course:501",
      source: "campus-ontrack",
      kind: "course",
      title: "Object-oriented design and implementation",
      url: `${ONTRACK_BASE}/#/projects/501`,
      facets: [
        expect.objectContaining({
          type: "course-identity",
          data: expect.objectContaining({
            platform: "ontrack",
            platformId: "501",
            unitId: "77",
            code: "FIT2099",
            status: "active",
            targetGrade: "C (Credit)",
          }),
        }),
      ],
    });

    const task31 = tasks.find((item) => item.title.startsWith("3.1P"));
    expect(task31).toMatchObject({
      source: "campus-ontrack",
      kind: "task",
      title: "3.1P Class diagrams",
    });
    expect(task31?.body).toContain("Feedback from Tessa Moore (2026-04-07):");
    expect(task31?.body).toContain("label your multiplicities on every association");
    expect(task31?.facets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "course-membership", data: { course: "course:501" } }),
        expect.objectContaining({
          type: "submission",
          data: expect.objectContaining({ status: "complete", statusLabel: "Complete", submittedOn: "2026-04-02", completedOn: "2026-04-07" }),
        }),
        expect.objectContaining({
          type: "deadline",
          data: expect.objectContaining({ dueAt: "2026-04-03T12:00:00.000Z", dueDate: "2026-04-03", dateOnly: true }),
        }),
      ]),
    );

    const task32 = tasks.find((item) => item.title.startsWith("3.2C"));
    expect(task32?.body).toContain("Feedback from Tessa Moore (2026-04-14):");
    expect(task32?.body).toContain("missing the return messages from GameMap");
    expect(task32?.facets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "submission",
          data: expect.objectContaining({ status: "fix_and_resubmit", statusLabel: "Fix and Resubmit" }),
        }),
      ]),
    );

    const task51 = tasks.find((item) => item.title.startsWith("5.1P"));
    expect(task51?.facets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "submission", data: expect.objectContaining({ status: "not_started" }) }),
        expect.objectContaining({ type: "deadline", data: expect.objectContaining({ dueAt: "2026-04-24T12:00:00.000Z" }) }),
      ]),
    );
  });

  it("handles flexible dates, special consideration, grades, student vs tutor comments, and inactive units", async () => {
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      expect(url.pathname.startsWith("/subpath/")).toBe(true);
      const path = url.pathname.replace(/^\/subpath\//, "");
      if (path === "api/projects") {
        return Response.json([
          {
            id: 10,
            unit: { id: 20, code: "FIT2099 S1 2026", name: "OO Design", active: true, start_date: "2026-03-02", allow_flexible_dates: true },
            target_grade: 2,
            user_id: 99,
            unit_id: 20,
          },
          {
            id: 11,
            unit: { id: 21, code: "OLD1000", name: "Old Unit", active: false, start_date: "2025-03-01", allow_flexible_dates: false },
            target_grade: 0,
            user_id: 99,
            unit_id: 21,
          },
        ]);
      }
      if (path === "api/projects/10") {
        return Response.json({
          id: 10,
          unit: { id: 20, code: "FIT2099 S1 2026", name: "OO Design", active: true, start_date: "2026-03-02", allow_flexible_dates: true },
          target_grade: 2,
          submitted_grade: null,
          spec_con_days: 3,
          tasks: [
            {
              id: 1001,
              task_definition_id: 2001,
              status: "complete",
              due_date: "2026-04-10",
              target_due_date: "2026-04-12",
              target_start_date: "2026-04-01",
              submission_date: "2026-04-11",
              completion_date: "2026-04-13",
              extensions: 0,
              times_assessed: 2,
              grade: 3,
              quality_pts: 4,
              include_in_portfolio: true,
              num_new_comments: 1,
            },
          ],
        });
      }
      if (path === "api/units/20") {
        return Response.json({
          id: 20,
          code: "FIT2099 S1 2026",
          name: "OO Design",
          active: true,
          start_date: "2026-03-02",
          allow_flexible_dates: true,
          grade_definitions: [
            { id: "P", value: 0, name: "Pass", abbreviation: "P" },
            { id: "C", value: 1, name: "Credit", abbreviation: "C" },
            { id: "D", value: 2, name: "Distinction", abbreviation: "D" },
            { id: "HD", value: 3, name: "High Distinction", abbreviation: "HD" },
          ],
          task_definitions: [
            {
              id: 2001,
              abbreviation: "4.2D",
              name: "Architecture essay",
              description: "Explain your architecture choices.",
              target_grade: 2,
              start_date: "2026-04-01",
              target_date: "2026-04-10",
              due_date: "2026-04-10",
              is_graded: true,
              max_quality_pts: 5,
            },
          ],
        });
      }
      if (path === "api/projects/10/task_def_id/2001/comments") {
        return Response.json([
          {
            id: 501,
            comment: "Please check section 2.",
            has_attachment: false,
            type: "text",
            is_new: false,
            reply_to_id: null,
            author: { id: 99, first_name: "Sam", last_name: "Rivera", email: "" },
            recipient: { id: 88, first_name: "Tessa", last_name: "Moore", email: "" },
            created_at: "2026-04-11T04:00:00.000Z",
            recipient_read_time: null,
          },
          {
            id: 502,
            comment: "Strong analysis of cohesion and coupling.",
            has_attachment: false,
            type: "text",
            is_new: true,
            reply_to_id: null,
            author: { id: 88, first_name: "Tessa", last_name: "Moore", email: "" },
            recipient: { id: 99, first_name: "Sam", last_name: "Rivera", email: "" },
            created_at: "2026-04-13T05:00:00.000Z",
            recipient_read_time: null,
          },
        ]);
      }
      return Response.json({ error: "Not found" }, { status: 404 });
    });

    const plugin = new OnTrackPlugin({
      baseUrl: "https://ontrack.example.edu/subpath/",
      username: "srivera",
      token: "secret-token",
      fetch: fetcher,
    });

    const items = await plugin.pull();
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: "course:10",
      facets: [expect.objectContaining({ type: "course-identity", data: expect.objectContaining({ term: "S1 2026" }) })],
    });

    const task = items[1]!;
    // Flexible target_due_date (2026-04-12) + 3 special consideration days = 2026-04-15.
    expect(task.facets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "deadline",
          data: expect.objectContaining({ dueAt: "2026-04-15T12:00:00.000Z", dueDate: "2026-04-15", targetDate: "2026-04-12" }),
        }),
        expect.objectContaining({
          type: "grade",
          data: expect.objectContaining({ grade: "HD (High Distinction)", qualityPts: 4, maxQualityPts: 5 }),
        }),
      ]),
    );
    // Newest tutor feedback comes first in body, followed by student comment, description, and date summary.
    expect(task.body?.indexOf("Feedback from Tessa Moore (2026-04-13): Strong analysis")).toBe(0);
    expect(task.body).toContain("Student comment (Sam Rivera, 2026-04-11): Please check section 2.");
    expect(task.body).toContain("Target date: 2026-04-12 · Due date: 2026-04-15");
  });

  it("throws HttpStatusError on 401/419 without leaking the auth token", async () => {
    const plugin = new OnTrackPlugin({
      baseUrl: ONTRACK_BASE,
      username: "srivera",
      token: "very-secret-ontrack-token",
      fetch: vi.fn<typeof fetch>(async () => Response.json({ error: "Expired" }, { status: 419 })),
    });

    await expect(plugin.pull()).rejects.toThrow(HttpStatusError);
    await expect(plugin.pull()).rejects.not.toThrow(/very-secret-ontrack-token/);
  });

  it("records status changes and new feedback in the kernel change ledger while staying quiet on unchanged pulls", async () => {
    const db = await createTestDb();
    const world = generateWorld();
    let moment = mel("2026-04-10 09:00");
    const plugin = new OnTrackPlugin({
      baseUrl: ONTRACK_BASE,
      username: "srivera",
      token: "eval-token",
      fetch: fakeOnTrackFetch(world, { at: () => moment }),
    });
    const kernel = new Kernel(new D1ItemStore(db), () => new Date(moment));

    // Initial sync on 10 Apr: 3.2C is ready_for_feedback with no comments yet.
    const first = await kernel.ingest(await plugin.pull());
    expect(first.created).toBe(10); // 1 course + 9 tasks

    // Re-syncing at the same moment emits zero changes.
    const repeat = await kernel.ingest(await plugin.pull());
    expect(repeat.updated).toBe(0);
    expect(repeat.events).toHaveLength(0);

    // On 15 Apr, 3.2C has moved to fix_and_resubmit and gained tutor feedback.
    moment = mel("2026-04-15 09:00");
    const second = await kernel.ingest(await plugin.pull());
    const stateChange = second.events.find((event) => event.type === "state.changed" && event.title.startsWith("3.2C"));
    const feedbackChange = second.events.find((event) => event.type === "content.changed" && event.title.startsWith("3.2C"));
    expect(stateChange).toMatchObject({
      source: "campus-ontrack",
      kind: "task",
      before: "ready_for_feedback",
      after: "fix_and_resubmit",
    });
    expect(feedbackChange).toBeDefined();
    expect(JSON.stringify(feedbackChange?.after)).toContain("missing the return messages from GameMap");
  });
});
