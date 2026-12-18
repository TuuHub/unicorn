// The Moodle MCP server as moodle-cli's Worker builds it (src/worker/session-broker.ts), over a
// fake client port. When the session has expired the Worker hands the server its signed-out
// gateway and an instruction to sign in; this does the same.
import "./date-shim";
import { createMoodleGateway, MoodleGatewayError } from "@moodle-src/mcp/gateway.ts";
import { createMoodleMcpServer } from "@moodle-src/mcp/server.ts";
import { serveMoodleMcpStdio } from "@moodle-src/mcp/stdio.ts";
import { MoodleClientCoreApiError } from "@moodle-src/moodle-client-core.ts";
import { searchForumContent } from "@moodle-src/moodle-forum-search-core.ts";
import { parseTodoItems } from "@moodle-src/parsers.ts";
import { fakeMoodlePort } from "../fake-moodle";
import { at, isExpired, trace, world } from "./common";

const expired = isExpired("moodle");
const port = fakeMoodlePort(world, { at, expired }, { ApiError: MoodleClientCoreApiError as never, parseTodoItems: parseTodoItems as never, searchForumContent: searchForumContent as never });
// session-broker.ts's signedOutGateway(), copied: it is not exported.
function signedOutGateway() {
  const fail = async (): Promise<never> => {
    throw new MoodleGatewayError("auth", "No Moodle session is signed in.");
  };
  return { getUser: fail, getOverview: fail, getDue: fail, listCourses: fail, getCourse: fail, listActivities: fail, getActivity: fail, getQuizAttempt: fail, getGrades: fail, listForums: fail, searchForums: fail, getThread: fail, getFile: fail, listThreads: fail, listNewsForums: fail };
}
const gateway = expired() ? signedOutGateway() : createMoodleGateway(port as never);
const signInUrl = "https://moodle-mcp.example.workers.dev/login";
const instructions = expired() ? [`Moodle is not signed in yet; ask the user to open ${signInUrl} and sign in.`] : [];
const server = createMoodleMcpServer(gateway, { instructions, signInUrl });

const traced = {
  async handle(input: any, context?: any) {
    const response = await server.handle(input, context);
    if (input?.method === "tools/call") {
      const result = (response as any)?.result;
      const text = (result?.content ?? []).map((part: any) => part.text ?? "").join("\n") || JSON.stringify((response as any)?.error ?? {});
      trace("moodle", input.params?.name, input.params?.arguments, Boolean((response as any)?.error || result?.isError), text);
    }
    return response;
  },
};
await serveMoodleMcpStdio(traced as never, { input: process.stdin, output: process.stdout });
