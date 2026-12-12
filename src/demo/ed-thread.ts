// The demo's Ed thread reader. A real deployment reads a thread live from Ed with the student's
// token (EdPlugin.thread); the demo has no Ed, so it reads the conversation the seed stored with
// the thread (src/demo/seed.ts, raw.demo_thread) and shows it the same way.

import { HttpStatusError } from "../plugins/http-error";
import type { EdPost, EdThreadView } from "../plugins/campus/ed-plugin";

interface StoredThread {
  author?: { name?: string; courseRole?: string };
  category?: string;
  demo_thread?: { answers?: EdPost[]; comments?: EdPost[] };
}

export async function demoEdThread(db: D1Database, threadId: number): Promise<EdThreadView> {
  const row = await db
    .prepare("SELECT title, timestamp, body, raw_json FROM items WHERE source = 'campus-ed' AND item_id = ? AND archived_at IS NULL")
    .bind(`thread:${threadId}`)
    .first<{ title: string; timestamp: string; body: string | null; raw_json: string }>();
  if (!row) throw new HttpStatusError(404, "No such thread in the demo.");
  let raw: StoredThread = {};
  try {
    raw = JSON.parse(row.raw_json) as StoredThread;
  } catch {
    raw = {};
  }
  const engagement = await db
    .prepare("SELECT json_extract(data_json, '$.votes') AS votes FROM facets WHERE source = 'campus-ed' AND item_id = ? AND type = 'engagement'")
    .bind(`thread:${threadId}`)
    .first<{ votes: number | null }>()
    .catch(() => null);
  const role = raw.author?.courseRole ?? null;
  return {
    title: row.title,
    category: raw.category ?? null,
    // Empty: there is no Ed to open. The reader hides "Open in Ed" without a link.
    url: "",
    post: {
      author: raw.author?.name ?? "Anonymous",
      role: role === "student" ? null : role,
      at: row.timestamp,
      body: row.body ?? "",
      endorsed: false,
      votes: engagement?.votes ?? 0,
      replies: [],
    },
    answers: raw.demo_thread?.answers ?? [],
    comments: raw.demo_thread?.comments ?? [],
  };
}
