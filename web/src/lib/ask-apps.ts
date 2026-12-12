import type { AskClient } from "@/types";

// The chat apps a prompt from the panel can open in. ChatGPT fills its box from ?q= and never
// sends on its own; Claude's ?q= has come and gone, and Gemini has none, so opening always copies
// the prompt too and the student pastes if the box is empty.
export const ASK_APPS: Array<{ id: AskClient; label: string; prefills: boolean; url: (prompt: string) => string }> = [
  { id: "chatgpt", label: "ChatGPT", prefills: true, url: (p) => `https://chatgpt.com/?q=${encodeURIComponent(p)}` },
  { id: "claude", label: "Claude", prefills: false, url: (p) => `https://claude.ai/new?q=${encodeURIComponent(p)}` },
  { id: "gemini", label: "Gemini", prefills: false, url: () => "https://gemini.google.com/app" },
];

export function askApp(id: AskClient | null | undefined) {
  return ASK_APPS.find((app) => app.id === id) ?? null;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Copies first, while this tab still has focus, then opens the app in a new tab. */
export function openInApp(app: (typeof ASK_APPS)[number], prompt: string): void {
  void copyText(prompt);
  window.open(app.url(prompt), "_blank", "noopener,noreferrer");
}

/** What the student is told after opening, so they know whether to paste. */
export function openedNote(app: (typeof ASK_APPS)[number]): string {
  return app.prefills ? `${app.label} opened with the prompt in its box. Press send there.` : `${app.label} opened and the prompt is copied. Paste it into a new chat and send.`;
}
