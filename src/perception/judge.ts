// A judge answers typed questions about one text (ADR-0067): yes/no or pick one of named options,
// each answer with a probability. It writes no text and runs no loop, which is what the ADR-0034
// amendment allows at ingest. Providers are adapters behind this interface.

export type Question =
  | { id: string; kind: "yesno"; instructions: string; yes?: string; no?: string }
  | { id: string; kind: "choice"; instructions: string; options: Record<string, string> };

export interface Answer {
  /** "yes"/"no" for a yes/no question, the option id for a choice. */
  answer: string;
  /** Probability of `answer`. */
  probability: number;
  /** Probability of every answer the question allows. */
  distribution: Record<string, number>;
}

export interface Judgment {
  answers: Record<string, Answer>;
  inputTokens: number | null;
}

export interface Judge {
  /** Provider adapter, e.g. "gemini-decision". */
  readonly name: string;
  /** Model the provider ran, stored with every annotation. */
  readonly model: string;
  judge(input: string, questions: Question[]): Promise<Judgment>;
}

/** The provider refused the input (a safety filter). Stored so the item is not retried hourly. */
export class JudgeBlockedError extends Error {
  constructor(readonly code: string) {
    super(`judge refused the input: ${code}`);
    this.name = "JudgeBlockedError";
  }
}

/** The provider refused the key or the quota is spent (401, 403, 429): stop this cycle's batch. */
export class JudgeUnavailableError extends Error {
  constructor(readonly status: number) {
    super(`judge unavailable: http ${status}`);
    this.name = "JudgeUnavailableError";
  }
}
