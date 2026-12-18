// What every comparison stdio server shares: the world, the moment and which sessions expired.
import { appendFileSync } from "node:fs";
import { generateWorld, WORLD_NOW } from "../semester";

export const world = generateWorld();
export const at = () => process.env.COMPARE_AT || WORLD_NOW;
/** Sources whose session has expired in this scenario: moodle, edstem, ontrack. */
const expired = new Set((process.env.COMPARE_EXPIRED ?? "").split(",").map((entry) => entry.trim()).filter(Boolean));
export const isExpired = (source: string) => () => expired.has(source);

/** One NDJSON line per tool call, in door-stdio's trace format, named "<server>:<tool>". */
export function trace(server: string, name: string, input: unknown, isError: boolean, preview: string): void {
  const file = process.env.UNICORN_EVAL_TRACE;
  if (!file) return;
  appendFileSync(file, `${JSON.stringify({ ts: Date.now(), name: `${server}:${name}`, input: input ?? {}, isError, preview: preview.slice(0, 400) })}\n`);
}

/** Wraps an SDK transport so each tools/call and its answer reach the trace. */
export function traceTransport(server: string, transport: { onmessage?: (message: any, extra?: any) => void; send: (message: any, options?: any) => Promise<void> }): void {
  const pending = new Map<unknown, { name: string; input: unknown }>();
  const onmessage = transport.onmessage;
  transport.onmessage = (message: any, extra?: any) => {
    if (message?.method === "tools/call") pending.set(message.id, { name: message.params?.name, input: message.params?.arguments });
    onmessage?.(message, extra);
  };
  const send = transport.send.bind(transport);
  transport.send = async (message: any, options?: any) => {
    const call = message && pending.get(message.id);
    if (call) {
      pending.delete(message.id);
      const text = (message.result?.content ?? []).map((part: any) => part.text ?? "").join("\n") || JSON.stringify(message.error ?? message.result ?? {});
      trace(server, call.name, call.input, Boolean(message.error || message.result?.isError), text);
    }
    return send(message, options);
  };
}
