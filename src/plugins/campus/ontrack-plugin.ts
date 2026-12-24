// OnTrack in the hourly sync (ADR-0069), through ontrack/core: each current unit is a course, and
// each of its tasks an assessment with its due date, status and grade. Task comments are not read
// here: OnTrack marks a task's comments read when their history is fetched, and the student must
// still see their tutor's unread replies in OnTrack. An agent reads them on demand
// (`ontrack_chat`).

import type { OnTrackService } from "ontrack/core";
import type { Facet, ItemInput } from "../../kernel/types";
import type { Plugin } from "../plugin";
import { toJson } from "../source-values";

interface ProjectSummary {
  id: number;
  unit: { id: number; code: string; name: string; start_date?: string | null; end_date?: string | null; active?: boolean | null };
}

interface TaskRow {
  id: number;
  task_definition_id: number;
  abbreviation: string;
  name: string;
  status: string;
  status_label?: string;
  due_date: string | null;
  target_date: string | null;
  deadline?: string | null;
  submission_date?: string | null;
  completion_date?: string | null;
  grade?: number | null;
  grade_label?: string;
  target_grade_label?: string;
}

// Statuses that mean the student has nothing left to do on the task.
const DONE = new Set(["complete", "discuss", "demonstrate", "ready_for_feedback", "time_exceeded"]);

export function isDoneOnOnTrack(status: string): boolean {
  return DONE.has(status);
}

export interface OnTrackPluginOptions {
  service: () => Promise<OnTrackService>;
  baseUrl: string;
  now?: () => Date;
}

export class OnTrackPlugin implements Plugin {
  readonly id = "campus-ontrack";

  constructor(private readonly options: OnTrackPluginOptions) {}

  complete(): string[] {
    return ["course", "assessment"];
  }

  async pull(): Promise<ItemInput[]> {
    const service = await this.options.service();
    const projects = (await service.projects({ includeInactive: false })) as ProjectSummary[];
    const items: ItemInput[] = [];
    for (const project of projects) {
      const snapshot = (await service.project(project.id)) as { tasks?: TaskRow[] };
      items.push(this.course(project));
      for (const task of snapshot.tasks ?? []) {
        const item = this.task(project, task);
        if (item) items.push(item);
      }
    }
    return items;
  }

  private course(project: ProjectSummary): ItemInput {
    const unit = project.unit;
    return {
      id: `course:${unit.id}`,
      source: this.id,
      kind: "course",
      title: `${unit.code} ${unit.name}`.trim(),
      timestamp: unit.start_date ? new Date(`${unit.start_date}T00:00:00Z`).toISOString() : "1970-01-01T00:00:00.000Z",
      url: `${this.options.baseUrl}/#/projects/${project.id}/dashboard`,
      raw: toJson(project),
      facets: [
        {
          type: "course-identity",
          data: { platform: "ontrack", platformId: String(unit.id), code: unit.code, status: unit.active === false ? "archived" : "active" },
          capabilities: [{ name: "has-visibility", primitive: "state", field: "status" }],
        },
      ],
    };
  }

  private task(project: ProjectSummary, task: TaskRow): ItemInput | null {
    const due = task.deadline ?? task.due_date ?? task.target_date;
    if (!task.task_definition_id) return null;
    const dueAt = due ? new Date(/T/.test(due) ? due : `${due}T23:59:00+10:00`).toISOString() : null;
    const facets: Facet[] = [
      {
        type: "course-membership",
        data: { course: `course:${project.unit.id}` },
        capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }],
      },
      {
        type: "submission",
        data: { status: isDoneOnOnTrack(task.status) ? "submitted" : task.status },
        capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }],
      },
    ];
    if (dueAt) {
      facets.unshift({ type: "deadline", data: { dueAt }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] });
    }
    if (task.grade !== null && task.grade !== undefined) {
      facets.push({
        type: "grade",
        data: { grade: task.grade_label || String(task.grade), range: null },
        capabilities: [{ name: "has-grade", primitive: "state", field: "grade" }],
      });
    }
    return {
      id: `task:${project.id}:${task.task_definition_id}`,
      source: this.id,
      kind: "assessment",
      title: `${task.abbreviation} ${task.name}`.trim(),
      timestamp: dueAt ?? new Date(0).toISOString(),
      url: `${this.options.baseUrl}/#/projects/${project.id}/dashboard/${encodeURIComponent(task.abbreviation)}`,
      body: [task.status_label ?? task.status, task.target_grade_label ? `target ${task.target_grade_label}` : ""].filter(Boolean).join(", "),
      raw: toJson(task),
      facets,
    };
  }
}
