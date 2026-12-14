// Gemini Decision 1 behind the Judge interface (ADR-0067). One POST per item: the item's text is the
// shared input and every question is asked over it at once; the API returns probabilities and no
// output tokens. Request and answer shapes follow aistudio.google.com/docs/decisions-api
// (read 2026-12-14): `noul` questions answer `noul` = P(yes), `choice` questions answer `choice`
// plus `probabilities` per option; a safety refusal is HTTP 400 with an error code.
import { JudgeBlockedError, JudgeUnavailableError, type Answer, type Judge, type Judgment, type Question } from "./judge";

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/decisions";
const SAFETY_CODES = new Set(["safety", "prohibited_content", "blocklist", "image_safety", "content_blocked"]);

type ApiAnswer = { type?: string; noul?: number; choice?: string; probabilities?: Record<string, number>; confidence?: number };

export class GeminiDecisionJudge implements Judge {
  readonly name = "gemini-decision";
  readonly model = "gemini-decision-1";

  constructor(
    private readonly apiKey: string,
    private readonly fetcher: typeof fetch = fetch,
    private readonly timeoutMs = 15_000,
  ) {}

  async judge(input: string, questions: Question[]): Promise<Judgment> {
    const body = { model: this.model, input, questions: Object.fromEntries(questions.map((q) => [q.id, toApi(q)])) };
    const response = await this.fetcher(ENDPOINT, {
      method: "POST",
      headers: { "x-goog-api-key": this.apiKey, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const json = (await response.json().catch(() => ({}))) as { answers?: Record<string, ApiAnswer>; usage?: { total_input_tokens?: number }; error?: { code?: unknown; status?: unknown } };
    if (!response.ok || !json.answers) {
      const code = typeof json.error?.code === "string" ? json.error.code : typeof json.error?.status === "string" ? json.error.status : "";
      if (response.status === 400 && SAFETY_CODES.has(code.toLowerCase())) throw new JudgeBlockedError(code.toLowerCase());
      if (response.status === 401 || response.status === 403 || response.status === 429) throw new JudgeUnavailableError(response.status);
      // Never echo the body: it can quote the input, which is a student's forum text.
      throw new Error(`gemini decision failed: http ${response.status}${code ? ` ${code}` : ""}`);
    }
    const answers: Record<string, Answer> = {};
    for (const question of questions) {
      const raw = json.answers[question.id];
      if (raw) answers[question.id] = fromApi(question, raw);
    }
    return { answers, inputTokens: typeof json.usage?.total_input_tokens === "number" ? json.usage.total_input_tokens : null };
  }
}

function toApi(question: Question): Record<string, unknown> {
  if (question.kind === "choice") return { type: "choice", instructions: question.instructions, criteria: question.options };
  const criteria = question.yes || question.no ? { criteria: { ...(question.yes ? { true_description: question.yes } : {}), ...(question.no ? { false_description: question.no } : {}) } } : {};
  return { type: "noul", instructions: question.instructions, ...criteria };
}

function fromApi(question: Question, raw: ApiAnswer): Answer {
  if (question.kind === "yesno") {
    const yes = clamp(raw.noul ?? 0);
    return yes >= 0.5 ? { answer: "yes", probability: yes, distribution: { yes, no: 1 - yes } } : { answer: "no", probability: 1 - yes, distribution: { yes, no: 1 - yes } };
  }
  const distribution = Object.fromEntries(Object.keys(question.options).map((id) => [id, clamp(raw.probabilities?.[id] ?? 0)]));
  const top = raw.choice && raw.choice in distribution ? raw.choice : Object.entries(distribution).sort((a, b) => b[1] - a[1])[0]![0];
  return { answer: top, probability: distribution[top] ?? clamp(raw.confidence ?? 0), distribution };
}

const clamp = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);
