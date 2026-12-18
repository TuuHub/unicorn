// The perception step (ADR-0067), run on its own after the hourly cycle: in the Worker it is a
// separate Durable Object alarm, so its fetches (one judge call per item, plus one Ed read for a
// thread with replies) never eat into the subrequest budget of sync, notifications or the digest.
// Never throws; logs counts only.
import { labelStructure } from "../kernel/courses";
import { EdPlugin } from "../plugins/campus/ed-plugin";
import type { Env } from "../runtime/cycle";
import { D1SourceCredentialStore, resolveEdCredentials } from "../sources";
import { STAFF_ROLES } from "../kernel/staff-roles";
import { DEFAULT_LIMIT, judgeFor, perceive, perceivedLinks, perceptionMode, type PerceiveOutcome, type StaffReplies, type StaffReply } from "./perceive";
import type { EdPost } from "../plugins/campus/ed-plugin";
import { withJudgeKey } from "./judge-key";

export async function runPerception(rawEnv: Env, now: () => Date = () => new Date()): Promise<PerceiveOutcome | null> {
  const env = await withJudgeKey(rawEnv);
  const mode = perceptionMode(env);
  const judge = judgeFor(env);
  if (mode === "off" || !judge) return null;
  try {
    const limit = Number.parseInt(env.PERCEPTION_MAX_PER_RUN ?? "", 10);
    const outcome = await perceive(env.DB, judge, {
      mode,
      limit: Number.isFinite(limit) && limit >= 0 ? limit : DEFAULT_LIMIT,
      now,
      staffReplies: await edStaffReplies(env),
    });
    if (outcome.judged || outcome.blocked || outcome.failed || outcome.unavailable) {
      console.log(JSON.stringify({ event: "perceived", ...outcome }));
    }
    // Mode on: file what the judge could place now, rather than at the next cycle.
    if (mode === "on" && outcome.judged > 0) await labelStructure(env.DB, { perceivedLinks: await perceivedLinks(env.DB) });
    return outcome;
  } catch (error) {
    console.error(JSON.stringify({ event: "perceive_failed", message: error instanceof Error ? error.message : String(error) }));
    return null;
  }
}

async function edStaffReplies(env: Env): Promise<StaffReplies | undefined> {
  const options = await new D1SourceCredentialStore(env.DB, env.ADMIN_TOKEN)
    .get("ed")
    .then((lookup) => resolveEdCredentials(env, lookup))
    .catch(() => null);
  if (!options) return undefined;
  const ed = new EdPlugin(options);
  return async ({ source, itemId, kind }) => {
    const id = Number(itemId.replace(/^thread:/, ""));
    if (source !== ed.id || kind !== "thread" || !Number.isInteger(id)) return null;
    const view = await ed.thread(id);
    return staffReplyPosts([...view.answers, ...view.comments]);
  };
}

/** Staff posts in a thread's answers and comments, oldest first, with author and role. */
export function staffReplyPosts(posts: EdPost[]): StaffReply[] {
  const out: StaffReply[] = [];
  const walk = (list: EdPost[]) => {
    for (const post of list) {
      if (post.role && STAFF_ROLES.has(post.role.toLowerCase())) {
        out.push({ at: post.at, body: post.body, author: post.author, role: post.role, endorsed: post.endorsed });
      }
      walk(post.replies);
    }
  };
  walk(posts);
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** Staff posts in a thread's answers and comments, oldest first. */
export function staffPosts(posts: EdPost[]): Array<{ at: string; body: string }> {
  return staffReplyPosts(posts).map(({ at, body }) => ({ at, body }));
}
