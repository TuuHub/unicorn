// Deterministic assembler for a realistic semester's worth of fictional Ed Discussion threads
// across the demo's four Ed-enabled units (FIT2004, FIT2086, FIT3171, MAT1830).
//
// Everything here is invented: student names come from a generated pool disjoint from DEMO_STAFF,
// staff come only from DEMO_STAFF slots ("admin" | "tutor" | "tutor2"), and thread corpora live in
// src/demo/generated/*.json with deterministic PRNG assignment of fictional student personas.

import { DEMO_STAFF, type By, type DemoPost, type Thread } from "./semester";
import fit2004Raw from "./generated/fit2004.json";
import fit2086Raw from "./generated/fit2086.json";
import fit3171Raw from "./generated/fit3171.json";
import mat1830Raw from "./generated/mat1830.json";

const GENERATOR_SEED = 0x5f3759df;
export const GENERATED_THREAD_ID_START = 10001;

// 25 first names x 20 last names = 500 fictional student names, disjoint from DEMO_STAFF.
const STUDENT_FIRST_NAMES = [
  "Aiden",
  "Amara",
  "Caleb",
  "Chloe",
  "Daniel",
  "Elena",
  "Ethan",
  "Farah",
  "Grace",
  "Hana",
  "Isaac",
  "Jasmine",
  "Kai",
  "Liam",
  "Maya",
  "Nikhil",
  "Olivia",
  "Oscar",
  "Rohan",
  "Samira",
  "Sofia",
  "Tessa",
  "Victor",
  "Yuki",
  "Zoe",
] as const;

const STUDENT_LAST_NAMES = [
  "Alvarez",
  "Bhatia",
  "Brooks",
  "Cho",
  "Costa",
  "Das",
  "Foster",
  "Grant",
  "Hosseini",
  "Ibrahim",
  "Jensen",
  "Kim",
  "Lim",
  "Martin",
  "Nguyen",
  "Patel",
  "Silva",
  "Tan",
  "Walker",
  "Zhou",
] as const;

const STAFF_NAME_SET = new Set(
  DEMO_STAFF.flatMap((staff) => [staff.admin, staff.tutor, staff.tutor2]),
);

export const STUDENT_NAME_POOL: readonly string[] = STUDENT_FIRST_NAMES.flatMap((first) =>
  STUDENT_LAST_NAMES.map((last) => `${first} ${last}`),
).filter((name) => !STAFF_NAME_SET.has(name));

export const STUDENT_NAME_SET: ReadonlySet<string> = new Set(STUDENT_NAME_POOL);

export const STAFF_SLOTS = ["admin", "tutor", "tutor2"] as const;
const STAFF_SLOT_SET = new Set<string>(STAFF_SLOTS);

type Rng = () => number;

function mulberry32(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

interface RawReply {
  by: string;
  h: number;
  text: string;
  votes?: number;
}

interface RawPost {
  kind: "answer" | "comment";
  by: string;
  h: number;
  text: string;
  endorsed?: boolean;
  votes?: number;
  replies?: RawReply[];
}

interface RawThread {
  type: "question" | "post" | "announcement";
  category: string;
  subcategory?: string;
  daysAgo: number;
  op: string;
  title: string;
  body: string;
  votes?: number;
  posts?: RawPost[];
}

const UNIT_CORPORA: ReadonlyArray<{ unit: number; threads: readonly RawThread[] }> = [
  { unit: 0, threads: fit2004Raw as readonly RawThread[] },
  { unit: 1, threads: fit2086Raw as readonly RawThread[] },
  { unit: 2, threads: fit3171Raw as readonly RawThread[] },
  { unit: 3, threads: mat1830Raw as readonly RawThread[] },
];

const SLOT_MENTION_RE = /@?(student[2-9])\b/gi;

function firstName(actor: By): string {
  const space = actor.indexOf(" ");
  return space === -1 ? actor : actor.slice(0, space);
}

function threadRole(op: string): "student" | "tutor" | "admin" {
  if (op === "admin") return "admin";
  if (op === "tutor" || op === "tutor2") return "tutor";
  return "student";
}

export function generatedThreads(): Thread[] {
  const rng = mulberry32(GENERATOR_SEED);
  const out: Thread[] = [];
  let nextId = GENERATED_THREAD_ID_START;

  for (const { unit, threads } of UNIT_CORPORA) {
    for (const raw of threads) {
      const slotMap = new Map<string, By>();
      const usedStudents = new Set<string>();

      const pickStudent = (): string => {
        for (let attempt = 0; attempt < 16; attempt += 1) {
          const candidate = STUDENT_NAME_POOL[Math.floor(rng() * STUDENT_NAME_POOL.length)]!;
          if (!usedStudents.has(candidate)) {
            usedStudents.add(candidate);
            return candidate;
          }
        }
        for (const candidate of STUDENT_NAME_POOL) {
          if (!usedStudents.has(candidate)) {
            usedStudents.add(candidate);
            return candidate;
          }
        }
        return STUDENT_NAME_POOL[0]!;
      };

      const resolveActor = (token: string): By => {
        if (token === "anon" || STAFF_SLOT_SET.has(token)) return token as By;
        const existing = slotMap.get(token);
        if (existing !== undefined) return existing;
        const picked = pickStudent();
        slotMap.set(token, picked);
        return picked;
      };

      const resolveMentions = (text: string): string =>
        text.includes("student") || text.includes("Student")
          ? text.replace(SLOT_MENTION_RE, (_, slot: string) => firstName(resolveActor(slot.toLowerCase())))
          : text;

      const opBy = resolveActor(raw.op);
      slotMap.set("op", opBy);

      const maxHours = round2(raw.daysAgo * 24);
      const clampHour = (h: number, minH: number): number => {
        const clamped = Math.max(minH, Math.min(maxHours, h));
        return clamped === h ? h : round2(clamped);
      };

      const posts: DemoPost[] = [];
      for (const rawPost of raw.posts ?? []) {
        const postH = clampHour(rawPost.h, 0);
        const postBy = resolveActor(rawPost.by);
        const replies: DemoPost[] = [];
        let replyMinH = postH;
        for (const rawReply of rawPost.replies ?? []) {
          const replyH = clampHour(rawReply.h, replyMinH);
          replyMinH = replyH;
          const replyBy = resolveActor(rawReply.by);
          const reply: DemoPost = {
            kind: "comment",
            by: replyBy,
            h: replyH,
            text: resolveMentions(rawReply.text),
          };
          if (rawReply.votes !== undefined && rawReply.votes > 0) reply.votes = rawReply.votes;
          replies.push(reply);
        }
        const post: DemoPost = {
          kind: rawPost.kind,
          by: postBy,
          h: postH,
          text: resolveMentions(rawPost.text),
        };
        if (rawPost.endorsed) post.endorsed = true;
        if (rawPost.votes !== undefined && rawPost.votes > 0) post.votes = rawPost.votes;
        if (replies.length > 0) post.replies = replies;
        posts.push(post);
      }

      const item: Thread = {
        id: nextId++,
        unit,
        title: raw.title,
        daysAgo: raw.daysAgo,
        role: threadRole(raw.op),
        by: opBy,
        type: raw.type,
        category: raw.category,
        body: resolveMentions(raw.body),
      };
      if (raw.subcategory) item.subcategory = raw.subcategory;
      if (raw.votes !== undefined && raw.votes > 0) item.votes = raw.votes;
      if (posts.length > 0) item.posts = posts;

      out.push(item);
    }
  }

  return out;
}
