// A reusable, realistic mixed dataset for integration tests: one unit taught partly on Moodle and
// partly on Ed (same unit code, two sources, so the course resolver has to join them) and one unit
// marked on OnTrack.
//
// Each fixture calls the plugin's own `pull()` over fixed payloads, so the ItemInputs are exactly
// what the real mapper code produces, never a hand-duplicated guess at their shape.

import type { OnTrackService } from "ontrack/core";
import { EdPlugin } from "../../src/plugins/campus/ed-plugin";
import { MoodlePlugin } from "../../src/plugins/campus/moodle-plugin";
import { OnTrackPlugin } from "../../src/plugins/campus/ontrack-plugin";
import type { ItemInput } from "../../src/kernel/types";

// Fixed "now" for every fixture below, so due dates and created dates are deterministic across test runs and test files.
export const DATASET_NOW = new Date("2026-03-10T00:00:00.000Z");

function daysFromNow(days: number): string {
  return new Date(DATASET_NOW.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

function routedFetch(routes: Array<{ test: (url: string) => boolean; handle: (url: string) => Response }>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    for (const route of routes) {
      if (route.test(url)) {
        return route.handle(url);
      }
    }
    throw new Error(`dataset fixture: no route matched ${url}`);
  }) as typeof fetch;
}

// --- Moodle: course FIT2004 with two assignments (one graded, one not) ----

export async function buildMoodleFixture(): Promise<ItemInput[]> {
  const baseUrl = "https://moodle.example.edu";
  const fetcher = routedFetch([
    {
      test: (url) => url.startsWith(`${baseUrl}/my/`),
      handle: () => new Response('<html>"sesskey":"sk123"</html>', { status: 200 }),
    },
    {
      test: (url) => url.includes("/lib/ajax/service.php"),
      handle: () =>
        jsonResponse([
          {
            data: {
              courses: [
                {
                  id: 100,
                  startdate: Math.floor(new Date(daysFromNow(-40)).getTime() / 1000),
                  visible: true,
                  shortname: "FIT2004_S2_2026",
                  fullname: "Algorithms and Data Structures",
                },
              ],
            },
          },
          {
            data: {
              events: [
                {
                  id: 1,
                  purpose: "assessment",
                  modulename: "assign",
                  name: "Assignment 1",
                  timesort: Math.floor(new Date(daysFromNow(5)).getTime() / 1000),
                  url: `${baseUrl}/mod/assign/view.php?id=1`,
                  course: { id: 100 },
                  action: {},
                  grade: 87,
                  submissionstatus: "submitted",
                },
                {
                  id: 2,
                  purpose: "assessment",
                  modulename: "quiz",
                  name: "Assignment 2",
                  timesort: Math.floor(new Date(daysFromNow(12)).getTime() / 1000),
                  url: `${baseUrl}/mod/quiz/view.php?id=2`,
                  course: { id: 100 },
                  action: {},
                  submissionstatus: "unknown",
                },
              ],
            },
          },
        ]),
    },
  ]);

  const plugin = new MoodlePlugin({ baseUrl, session: "sess", fetch: fetcher, now: () => DATASET_NOW });
  return plugin.pull();
}

// --- Ed: same unit (FIT2004), three threads exercising the category ->
// assessment matcher's three outcomes: exact match, no match, ambiguous. ---

export async function buildEdFixture(): Promise<ItemInput[]> {
  const fetcher = routedFetch([
    {
      test: (url) => url.includes("/api/user"),
      handle: () =>
        jsonResponse({
          courses: [
            {
              course: {
                id: 200,
                status: "active",
                year: "2026",
                session: "S2",
                code: "FIT2004 S2 2026",
                name: "Algorithms and Data Structures",
              },
            },
          ],
        }),
    },
    {
      test: (url) => url.includes("/api/courses/200/threads"),
      handle: () =>
        jsonResponse({
          threads: [
            {
              id: 10,
              number: 1,
              course_id: 200,
              user_id: 1,
              user: { course_role: "student" },
              title: "Help with Assignment 1",
              category: "Assignment 1", // exact match -> course/FIT2004/assignment-1
              document: "Anyone else stuck on part B?",
              created_at: daysFromNow(-2),
              is_answered: false,
              is_locked: false,
              is_pinned: false,
              reply_count: 3,
              vote_count: 1,
              view_count: 20,
              star_count: 0,
            },
            {
              id: 11,
              number: 2,
              course_id: 200,
              user_id: 2,
              user: { id: 2, course_role: "tutor" },
              title: "Week 5 content released",
              category: "General", // no matching assessment -> course/FIT2004/general
              document: "Lecture recording for week 5 is up.",
              created_at: daysFromNow(-1),
              is_answered: true,
              is_locked: false,
              is_pinned: true,
              reply_count: 0,
              vote_count: 5,
              view_count: 80,
              star_count: 2,
            },
            {
              id: 12,
              number: 3,
              course_id: 200,
              user_id: 3,
              user: { course_role: "student" },
              title: "Which assignment is due first?",
              category: "Assignment", // ambiguous prefix match (both Assignment 1 and 2) -> general
              document: "Trying to plan my week.",
              created_at: daysFromNow(0),
              is_answered: false,
              is_locked: false,
              is_pinned: false,
              reply_count: 1,
              vote_count: 0,
              view_count: 5,
              star_count: 0,
            },
          ],
        }),
    },
  ]);

  const plugin = new EdPlugin({ token: "tok", fetch: fetcher, now: () => DATASET_NOW });
  return plugin.pull();
}

// --- OnTrack: a second, unrelated unit (FIT1045) with one finished task and one under way. ---

export async function buildOnTrackFixture(): Promise<ItemInput[]> {
  const unit = { id: 300, code: "FIT1045", name: "Introduction to programming", active: true, start_date: "2026-02-01" };
  const service = {
    projects: async () => [{ id: 77, unit }],
    project: async () => ({
      tasks: [
        { task_definition_id: 20, abbreviation: "5.1P", name: "Loops", status: "complete", target_grade_label: "Pass", due_date: daysFromNow(-3) },
        { task_definition_id: 21, abbreviation: "6.2C", name: "Records", status: "working_on_it", target_grade_label: "Credit", due_date: daysFromNow(7) },
      ],
    }),
  } as unknown as OnTrackService;
  return new OnTrackPlugin({ baseUrl: "https://ontrack.example.edu", service: async () => service, now: () => DATASET_NOW }).pull();
}

/** Everything the integration tests use: Moodle and Ed for FIT2004, OnTrack for FIT1045. */
export async function buildMixedDataset(): Promise<ItemInput[]> {
  return (await Promise.all([buildMoodleFixture(), buildEdFixture(), buildOnTrackFixture()])).flat();
}
