/** Reads one JSON-RPC answer from the pass: plain JSON, or the single event a 2025-era call gets. */
export async function mcpBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!(response.headers.get("content-type") ?? "").startsWith("text/event-stream")) return JSON.parse(text);
  const data = text.split("\n").filter((line) => line.startsWith("data:")).at(-1);
  if (!data) throw new Error(`No data in the event stream: ${text.slice(0, 200)}`);
  return JSON.parse(data.slice("data:".length));
}

export { RESULT_META } from "../../src/pass/server";
