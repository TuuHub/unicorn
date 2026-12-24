import { describe, expect, it, vi } from "vitest";
import { EdPlugin } from "../src/plugins/campus/ed-plugin";

const THREAD = {
  thread: {
    id: 5001,
    number: 12,
    course_id: 100,
    user_id: 7,
    title: "Is Q3 graded on style?",
    category: "Assignments",
    document: "Asking for a friend.",
    answers: [
      {
        user_id: 9,
        document: "Yes, 10%.",
        created_at: "2026-11-05T10:00:00Z",
        is_endorsed: true,
        vote_count: 3,
        comments: [{ user_id: 7, document: "Thanks!", created_at: "2026-11-05T11:00:00Z", comments: [] }],
      },
    ],
    comments: [{ user_id: 0, is_anonymous: true, document: "Same question.", comments: [] }],
  },
  users: [
    { id: 7, name: "Sam Student", course_role: "student" },
    { id: 9, name: "Tara Tutor", course_role: "tutor" },
  ],
};

describe("EdPlugin.thread", () => {
  it("reads a thread with answers, nested comments and resolved authors", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(THREAD));
    const view = await new EdPlugin({ token: "t", region: "au", fetch: fetcher }).thread(5001);

    expect(String(fetcher.mock.calls[0]![0])).toBe("https://edstem.org/api/threads/5001");
    expect(view).toMatchObject({
      title: "Is Q3 graded on style?",
      url: "https://edstem.org/au/courses/100/discussion/5001",
      post: { author: "Sam Student", role: "student", body: "Asking for a friend." },
      answers: [{ author: "Tara Tutor", role: "tutor", endorsed: true, votes: 3, replies: [{ author: "Sam Student", body: "Thanks!" }] }],
      comments: [{ author: "Anonymous", role: null }],
    });
  });
});
