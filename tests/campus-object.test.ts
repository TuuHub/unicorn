import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/runtime/cycle";

const envWith = (answer: () => Promise<Response>) => {
  const asked: Request[] = [];
  const object = { fetch: async (request: Request) => (asked.push(request), answer()) };
  return { asked, env: { CAMPUS: { idFromName: (name: string) => name, get: () => object } } as unknown as Env };
};
const call = (env: Env, path: string, method = "POST") => worker.fetch(new Request(`https://unicorn.example${path}`, { method, ...(method === "POST" ? { body: "{}" } : {}) }), env);

describe("the Worker in front of the Campus object", () => {
  it("passes a request and its answer through", async () => {
    const { env, asked } = envWith(async () => new Response("event: message\n\n", { headers: { "content-type": "text/event-stream", "mcp-session-id": "x" } }));
    const answer = await call(env, "/mcp");
    expect(answer.status).toBe(200);
    expect(answer.headers.get("mcp-session-id")).toBe("x");
    expect(await answer.text()).toBe("event: message\n\n");
    expect(asked[0]!.url).toBe("https://unicorn.example/mcp");

    // A notification has no answer, and that is not a failure.
    expect((await call(envWith(async () => new Response(null, { status: 202 })).env, "/mcp")).status).toBe(202);
    expect((await call(envWith(async () => Response.redirect("https://unicorn.example/panel", 302)).env, "/", "GET")).status).toBe(302);
  });

  it("turns an answer that broke off into an error the agent can read", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = () => new Response(new ReadableStream({ start: (controller) => controller.error(new Error("exceeded CPU")) }));
    for (const answer of [async () => new Response(""), async () => broken(), async () => Promise.reject(new Error("object reset"))]) {
      const response = await call(envWith(answer).env, "/mcp");
      expect(response.status).toBe(503);
      expect(((await response.json()) as { error: { message: string } }).error.message).toContain("Unicorn stopped before it finished. Read again.");
    }
    const page = await call(envWith(async () => Promise.reject(new Error("object reset"))).env, "/panel", "GET");
    expect([page.status, await page.text()]).toEqual([503, "Unicorn stopped before it finished. Reload the page."]);
    quiet.mockRestore();
  });
});
