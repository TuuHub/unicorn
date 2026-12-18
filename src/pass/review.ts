// The panel's Review page: what agents wrote onto the course cards and the profile, for the
// student to confirm, edit or reject, plus each unit's card as agents see it.

import { buildCards, decideFact, pendingFacts, studentFact, type CardFact, type CourseCard } from "./cards";

export interface ReviewPayload {
  ok: true;
  pending: Array<CardFact & { scope: string }>;
  profile: CardFact[];
  cards: CourseCard[];
}

export async function reviewPayload(db: D1Database, now: Date, fetcher: typeof fetch = fetch): Promise<ReviewPayload> {
  const [pending, built] = await Promise.all([
    pendingFacts(db),
    // A panel visit may fetch a couple of missing handbook pages; the rest come on the next visit.
    buildCards(db, { year: now.getUTCFullYear(), fetch: fetcher, now, maxHandbookFetches: 2 }),
  ]);
  return { ok: true, pending, profile: built.profile, cards: built.cards };
}

/** POST /panel/review: action confirm|reject (id, value to edit) or add (scope, field, value). */
export async function handleReviewPost(db: D1Database, form: FormData, now: Date): Promise<Response> {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const json = (body: Record<string, unknown>, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  const action = text("action");
  if (action === "confirm" || action === "reject") {
    const done = await decideFact(db, text("id"), action, action === "confirm" ? text("value") || undefined : undefined, now);
    return done ? json({ ok: true }) : json({ ok: false, error: "That entry is gone. Reload the page." }, 404);
  }
  if (action === "add") {
    const id = await studentFact(db, text("scope"), text("field"), text("value"), now);
    return id ? json({ ok: true, id }) : json({ ok: false, error: "Give a unit code (like FIT2004) or profile, a field and a value." }, 400);
  }
  return json({ ok: false, error: "Unknown action." }, 400);
}
