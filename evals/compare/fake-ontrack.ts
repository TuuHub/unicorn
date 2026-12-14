// OnTrack's REST API (Doubtfire), served from the semester world as it stood at one moment, for
// ontrack-cli's real HttpClient and OnTrackClient under the OnTrack MCP server. unicorn has no
// OnTrack plugin, so only the source arms read this.
import { type SemesterWorld, valueAt } from "./semester";

export const ONTRACK_BASE = "https://ontrack.example.edu";

export interface FakeOnTrackOptions {
  at: () => string;
  expired?: () => boolean;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const civil = (iso: string) => iso.slice(0, 10);

export function fakeOnTrackFetch(world: SemesterWorld, options: FakeOnTrackOptions): typeof fetch {
  const unit = world.units.find((entry) => entry.ontrack)!;
  const ids = unit.ontrack!;
  const people = new Map(world.edUsers.map((person) => [person.id, person]));
  const party = (id: number) => {
    const person = people.get(id)!;
    const [first, ...rest] = person.name.split(" ");
    return { id, first_name: first, last_name: rest.join(" ") || "-", email: "" };
  };
  const unitSummary = {
    id: ids.unitId,
    code: unit.code,
    name: unit.name,
    my_role: "Student",
    start_date: "2026-03-02",
    end_date: "2026-06-12",
    active: true,
    allow_flexible_dates: false,
  };
  const definitions = () =>
    world.ontrack.map((task) => ({
      id: task.defId,
      abbreviation: task.abbrev,
      name: task.name,
      description: task.description,
      target_grade: task.targetGrade,
      start_date: task.start,
      target_date: task.target,
      due_date: task.deadline,
      is_graded: false,
      max_quality_pts: 0,
      has_task_sheet: false,
      has_task_resources: false,
      upload_requirements: [{ key: "file0", name: "Submission", type: "document" }],
    }));
  const tasks = (at: string) =>
    world.ontrack.map((task) => ({
      id: task.taskId,
      task_definition_id: task.defId,
      status: valueAt(task.status, at) ?? "not_started",
      due_date: task.deadline,
      target_due_date: task.target,
      target_start_date: task.start,
      submission_date: task.submittedOn && task.submittedOn <= civil(at) ? task.submittedOn : null,
      completion_date: task.completedOn && task.completedOn <= civil(at) ? task.completedOn : null,
      moved_to_discuss_at: null,
      discuss_timeout_expiry_at: null,
      extensions: 0,
      times_assessed: task.comments.filter((comment) => comment.at <= at).length,
      grade: null,
      quality_pts: null,
      include_in_portfolio: true,
      num_new_comments: 0,
    }));

  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (options.expired?.()) return json(401, { error: "Authentication token expired" });
    if ((init?.method ?? "GET").toUpperCase() !== "GET") return json(403, { error: "Read-only in this world." });
    const path = target.pathname.replace(/^\//, "");
    const at = options.at();

    if (path === "api/auth/method") return json(200, { method: "saml", redirect_to: null });
    if (path === "api/projects") {
      return json(200, [{ id: ids.projectId, unit: unitSummary, target_grade: 1, portfolio_available: false, user_id: world.student.id, unit_id: ids.unitId }]);
    }
    if (path === `api/projects/${ids.projectId}`) {
      return json(200, { id: ids.projectId, unit: unitSummary, target_grade: 1, submitted_grade: null, compile_portfolio: false, portfolio_available: false, uses_draft_learning_summary: false, spec_con_days: 0, tasks: tasks(at) });
    }
    if (path === `api/units/${ids.unitId}`) {
      return json(200, {
        ...unitSummary,
        description: `${unit.code} ${unit.name}`,
        grade_definitions: [
          { id: "P", value: 0, name: "Pass", abbreviation: "P" },
          { id: "C", value: 1, name: "Credit", abbreviation: "C" },
          { id: "D", value: 2, name: "Distinction", abbreviation: "D" },
          { id: "HD", value: 3, name: "High Distinction", abbreviation: "HD" },
        ],
        task_definitions: definitions(),
      });
    }
    const comments = new RegExp(`^api/projects/${ids.projectId}/task_def_id/(\\d+)/comments$`).exec(path);
    if (comments) {
      const task = world.ontrack.find((entry) => entry.defId === Number(comments[1]));
      if (!task) return json(404, { error: "Task not found" });
      return json(200, task.comments.filter((comment) => comment.at <= at).map((comment) => ({
        id: comment.id,
        comment: comment.text,
        has_attachment: false,
        type: "text",
        is_new: false,
        reply_to_id: null,
        author: party(comment.author),
        recipient: party(world.student.id),
        created_at: comment.at,
        recipient_read_time: comment.at,
      })));
    }
    if (path === "api/unit_roles") return json(200, []);
    return json(404, { error: `Not found: ${path}` });
  };
}
