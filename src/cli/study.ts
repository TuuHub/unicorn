import { readFile, stat } from "node:fs/promises";

import type { Command } from "commander";

import { CliError } from "@bunizao/cli-kit/errors";
import { examples, helpSection } from "@bunizao/cli-kit/help";
import { mutating } from "@bunizao/cli-kit/program";

import { AmbiguousError, toCliError, type Candidate } from "./errors";
import { fileFromResult, humanBytes, saveFile, saveFileResult, type FileBytes, type SavedFile } from "./files";
import { resolveLocalPath } from "./moodle-files";
import type { Plan, Runtime, SourceError } from "./runtime";
import { configured, label, SOURCE_IDS, type SourceId } from "./sources";
import { deriveUnits, dueTable, edCourses, matchUnits, moodleCourses, moodleDue, ontrackCourses, ontrackDue, sortDue, unitCode, type DueRow, type SourceCourse, type UnitRow } from "./units";

// Layer 1 (ADR-0054 item 4): Unit-first verbs. Each spans every source this machine is signed in
// to and routes to the source that owns its target. When a target matches in two sources, the
// verb returns the candidates and does nothing.

const STUDY = "Study";
const ACT = "Act";

const withErrors = <T extends object>(value: T, errors: readonly SourceError[]) => (errors.length ? { ...value, errors } : value);

function positiveInt(raw: string, flag: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new CliError("usage", `${flag} must be a positive whole number.`);
  return value;
}

function sourceOption(raw: string): SourceId {
  if (!(SOURCE_IDS as readonly string[]).includes(raw)) throw new CliError("usage", "--source must be moodle, ed or ontrack.");
  return raw as SourceId;
}

type Outcome<T> = { source: SourceId; value: T };

export function registerStudy(program: Command, rt: Runtime): void {
  const loadUnits = async () => {
    const { results, errors } = await rt.across<SourceCourse[]>(SOURCE_IDS, async (source) => {
      if (source === "moodle") return moodleCourses(await rt.run("moodle", "units", { limit: 200 }));
      if (source === "ed") return edCourses(await rt.run("ed", "list_courses", {}));
      return ontrackCourses(await rt.run("ontrack", "units", { include_inactive: false }));
    });
    return { units: deriveUnits([...results.values()].flat()), errors };
  };

  /** The one unit a reference names. Two matches are returned as candidates, never guessed. */
  const resolveUnit = async (reference: string): Promise<UnitRow> => {
    const { units } = await loadUnits();
    const matches = matchUnits(units, reference);
    if (matches.length === 0) throw new CliError("not_found", `No current unit matches "${reference}".`, "Run `unicorn units` to see them.");
    if (matches.length > 1) {
      throw new AmbiguousError(`"${reference}" matches ${matches.length} units.`, matches.map((unit) => ({ id: unit.unit, name: `${unit.unit} ${unit.name}`.trim() })), "Run it again with the unit code.");
    }
    return matches[0]!;
  };

  /**
   * Try the same request on every source the unit spans and keep the one that owns the target.
   * `not_found` from a source means "not mine"; any other failure is reported, because a
   * signed-out source might have been the owner.
   */
  const route = async <T>(unit: UnitRow, wanted: readonly SourceId[], only: SourceId | undefined, what: string, attempt: (source: SourceId) => Promise<T>, describe: (source: SourceId, value: T) => Candidate): Promise<Outcome<T>> => {
    const setup = await rt.sources();
    const spanned = wanted.filter((source) => unit[source] !== undefined && configured(setup, source));
    if (only && !spanned.includes(only)) throw new CliError("not_found", `${unit.unit} has no ${label(only)} course this machine can reach.`, "Run `unicorn auth status` to see what is signed in.");
    const sources = only ? [only] : spanned;
    if (sources.length === 0) throw new CliError("not_found", `${unit.unit} is not on ${wanted.map(label).join(" or ")} for this account.`);
    const settled = await Promise.allSettled(sources.map(attempt));
    const found: Outcome<T>[] = [];
    const failures: { source: SourceId; error: CliError }[] = [];
    settled.forEach((outcome, index) => {
      const source = sources[index]!;
      if (outcome.status === "fulfilled") found.push({ source, value: outcome.value });
      else {
        const error = toCliError(outcome.reason);
        if (error instanceof AmbiguousError) throw error;
        if (error.code !== "not_found") failures.push({ source, error });
      }
    });
    if (found.length === 1) {
      for (const failure of failures) rt.io.stderr.write(`warning: ${label(failure.source)}: ${failure.error.message}\n`);
      return found[0]!;
    }
    if (found.length > 1) {
      throw new AmbiguousError(`"${what}" is in ${found.map((entry) => label(entry.source)).join(" and ")} for ${unit.unit}.`, found.map((entry) => describe(entry.source, entry.value)), `Run it again with --source ${found.map((entry) => entry.source).join(" or --source ")}.`);
    }
    if (failures.length > 0) {
      const { source, error } = failures[0]!;
      throw new CliError(error.code, `${label(source)}: ${error.message}`, error.hint);
    }
    throw new CliError("not_found", `Nothing in ${unit.unit} matches "${what}" on ${sources.map(label).join(" or ")}.`, `Run \`unicorn ${unit.unit}\` to see what the unit has.`);
  };

  const moodleRef = (unit: UnitRow, item: string): string | number => (/^\d+$/.test(item) ? Number(item) : `${unit.unit} ${item}`);

  // --- Reads --------------------------------------------------------------------------------

  const dueAcross = async (unit: string | undefined, days: number) => {
    const now = rt.now();
    const { results, errors } = await rt.across<DueRow[]>(["moodle", "ontrack"], async (source) => {
      if (source === "moodle") return moodleDue(await rt.run("moodle", "due", { days, limit: 200, ...(unit ? { unit } : {}) }));
      const projects = ontrackCourses(await rt.run("ontrack", "units", { include_inactive: false }));
      const wanted = unit ? projects.filter((project) => unitCode(project.code, project.name) === (unitCode(unit) ?? unit.toUpperCase())) : projects;
      const lists = await Promise.all(wanted.map(async (project) => ontrackDue(unitCode(project.code, project.name) ?? project.code ?? String(project.id), await rt.run("ontrack", "tasks", { unit: String(project.id) }), now, days)));
      return lists.flat();
    });
    return { due: sortDue([...results.values()].flat()), errors };
  };
  const forPeople = (command: Command, due: readonly DueRow[]) => (rt.format(command) === "table" ? dueTable(due, rt.now()) : due);

  program.action(async (_options: unknown, command: Command) => {
    const setup = await rt.sources();
    if (!SOURCE_IDS.some((source) => configured(setup, source))) {
      throw new CliError("auth", "Nothing is signed in on this machine yet.", "Start with `unicorn auth login`. `unicorn --help` shows everything else.");
    }
    const [{ units, errors }, due] = await Promise.all([loadUnits(), dueAcross(undefined, 14)]);
    const merged = [...errors, ...due.errors.filter((entry) => !errors.some((other) => other.source === entry.source))];
    await rt.emit(command, withErrors({ due: forPeople(command, due.due), units }, merged));
  });

  helpSection(
    program
      .command("units")
      .description("Your current units, each with the Moodle, Ed and OnTrack course it spans")
      .action(async (_options: unknown, command: Command) => {
        const { units, errors } = await loadUnits();
        await rt.emit(command, withErrors({ units }, errors));
      }),
    STUDY,
  );

  helpSection(
    program
      .command("unit")
      .description("One unit across its sources: Moodle sections, OnTrack tasks and recent Ed threads")
      .argument("<unit>", "Unit code or part of its name, e.g. FIT2094")
      .action(async (reference: string, _options: unknown, command: Command) => {
        const target = await resolveUnit(reference);
        const sourcesOf = SOURCE_IDS.filter((source) => target[source] !== undefined);
        const { results, errors } = await rt.across<unknown>(sourcesOf, async (source) => {
          const id = target[source]!;
          if (source === "moodle") return rt.run("moodle", "unit", { unit: Number(id) || String(id) });
          if (source === "ed") return rt.run("ed", "list_threads", { courseId: Number(id), limit: 10 });
          return rt.run("ontrack", "tasks", { unit: String(id) });
        });
        await rt.emit(command, withErrors({ unit: target, ...Object.fromEntries(results) }, errors));
      }),
    STUDY,
  );

  helpSection(
    program
      .command("due")
      .description("Deadlines across Moodle and OnTrack, soonest first")
      .argument("[unit]", "Unit code, e.g. FIT2094")
      .option("--days <n>", "How many days ahead", (raw) => positiveInt(raw, "--days"), 14)
      .action(async (unit: string | undefined, options: { days: number }, command: Command) => {
        const { due, errors } = await dueAcross(unit, options.days);
        await rt.emit(command, withErrors({ due: forPeople(command, due) }, errors));
      }),
    STUDY,
  );

  helpSection(
    program
      .command("grades")
      .description("Marks: the Moodle gradebook, plus Ed lesson grades when you name a unit")
      .argument("[unit]", "Unit code, e.g. FIT2094")
      .action(async (reference: string | undefined, _options: unknown, command: Command) => {
        if (!reference) {
          await rt.emit(command, await rt.run("moodle", "grades", {}));
          return;
        }
        const unit = await resolveUnit(reference);
        const { results, errors } = await rt.across<unknown>((["moodle", "ed"] as const).filter((source) => unit[source] !== undefined), async (source) =>
          source === "moodle" ? rt.run("moodle", "grades", { unit: Number(unit.moodle) || String(unit.moodle) }) : rt.run("ed", "list_grades", { courseId: Number(unit.ed) }),
        );
        await rt.emit(command, withErrors({ unit: unit.unit, ...Object.fromEntries(results) }, errors));
      }),
    STUDY,
  );

  helpSection(
    program
      .command("news")
      .description("Announcements and recent staff posts on Moodle")
      .argument("[unit]", "Unit code, e.g. FIT2094")
      .action(async (unit: string | undefined, _options: unknown, command: Command) => {
        await rt.emit(command, await rt.run("moodle", "news", unit ? { unit } : {}));
      }),
    STUDY,
  );

  helpSection(
    program
      .command("threads")
      .description("Recent Ed threads, with the #number that `read` and `reply` take")
      .argument("[unit]", "Unit code, e.g. FIT2094")
      .option("--limit <n>", "Threads per unit", (raw) => positiveInt(raw, "--limit"))
      .option("--unanswered", "Only questions nobody has answered")
      .action(async (reference: string | undefined, options: { limit?: number; unanswered?: boolean }, command: Command) => {
        const filter = options.unanswered ? { answered: false } : {};
        const courses = reference ? [await resolveUnit(reference)].filter((unit) => unit.ed !== undefined).map((unit) => ({ id: unit.ed!, unit: unit.unit })) : edCourses(await rt.run("ed", "list_courses", {})).map((course) => ({ id: course.id, unit: unitCode(course.code, course.name) ?? course.code ?? String(course.id) }));
        if (reference && courses.length === 0) throw new CliError("not_found", `${reference.toUpperCase()} has no Ed course for this account.`);
        const limit = options.limit ?? (reference ? 20 : 5);
        const lists = await Promise.all(courses.map(async (course) => asRows(await rt.run("ed", "list_threads", { courseId: Number(course.id), limit, ...filter })).map((thread) => ({ unit: course.unit, ...thread }))));
        const threads = lists.flat();
        await rt.emit(command, { threads: rt.format(command) === "table" ? threads.map((thread) => threadRow(thread)) : threads });
      }),
    STUDY,
  );

  helpSection(
    program
      .command("find")
      .description("Search Moodle activities and Ed threads at once")
      .argument("<query>", "What to look for")
      .argument("[unit]", "Unit code, e.g. FIT2094")
      .action(async (query: string, unit: string | undefined, _options: unknown, command: Command) => {
        const { results, errors } = await rt.across<unknown>(["moodle", "ed"], async (source) => {
          if (source === "moodle") return rt.run("moodle", "find", { query, ...(unit ? { unit } : {}) });
          const courses = edCourses(await rt.run("ed", "list_courses", {}));
          const code = unit ? unitCode(unit) ?? unit.toUpperCase() : undefined;
          const wanted = code ? courses.filter((course) => unitCode(course.code, course.name) === code) : courses;
          return Promise.all(wanted.map(async (course) => ({ unit: unitCode(course.code, course.name) ?? course.code, threads: await rt.run("ed", "search_threads", { courseId: Number(course.id), query }) })));
        });
        await rt.emit(command, withErrors(Object.fromEntries(results), errors));
      }),
    STUDY,
  );

  helpSection(
    examples(
      program
        .command("read")
        .description("Read one thing in a unit: an Ed thread (#42), an OnTrack task, or a Moodle activity")
        .argument("<unit>", "Unit code, e.g. FIT2094 (FIT2094#42 also works)")
        .argument("[item]", "#N for an Ed thread, a task such as 1.1P, or part of an activity's name")
        .option("--source <source>", "Where to look when two sources have it: moodle, ed or ontrack", sourceOption)
        .action(async (reference: string, itemArg: string | undefined, options: { source?: SourceId }, command: Command) => {
          const { unitRef, item } = splitTarget(reference, itemArg);
          const unit = await resolveUnit(unitRef);
          const thread = threadNumber(item);
          if (thread !== undefined) {
            if (unit.ed === undefined) throw new CliError("not_found", `${unit.unit} has no Ed course for this account.`);
            const text = await rt.run("ed", "read_thread", { courseId: Number(unit.ed), number: thread });
            await rt.emit(command, typeof text === "string" ? { source: "ed", unit: unit.unit, number: thread, markdown: text } : text, typeof text === "string" ? text : undefined);
            return;
          }
          const found = await route<unknown>(unit, ["ontrack", "moodle"], options.source, item, async (source) => (source === "ontrack" ? rt.run("ontrack", "task", { unit: String(unit.ontrack), task: item }) : rt.run("moodle", "item", { ref: moodleRef(unit, item) })), describeItem);
          await rt.emit(command, { source: found.source, unit: unit.unit, ...(found.value as object) });
        }),
      ["unicorn read FIT2094#42  # an Ed thread", "unicorn read FIT1045 1.1P  # an OnTrack task", 'unicorn read FIT2094 "Assignment 2"  # a Moodle activity'],
    ),
    STUDY,
  );

  // --- Writes -------------------------------------------------------------------------------

  helpSection(
    examples(
      mutating(
        program
          .command("submit")
          .description("Hand in files for a Moodle assignment or an OnTrack task")
          .argument("<unit>", "Unit code, e.g. FIT1045")
          .argument("<task>", "The task or assignment: 1.1P, or part of the assignment's name")
          .argument("[files...]", "Files to upload. OnTrack takes one per upload requirement, in the task's order")
          .option("--source <source>", "Where to submit when two sources have it: moodle or ontrack", sourceOption)
          .option("--final", "Moodle: also submit for grading, which Moodle cannot undo")
          .option("--replace", "Moodle: remove the files already in the submission first")
          .option("--text <text>", "Moodle: online text to save with the submission")
          .option("--accept-statement", "Moodle: tick the submission statement when the site requires one")
          .option("--type <type>", "OnTrack: ready_for_feedback, need_help or assess_in_portfolio", "ready_for_feedback")
          .option("--comment <text>", "OnTrack: a comment for your tutor, sent with the submission")
          .option("--accept-tii-eula", "OnTrack: accept the Turnitin licence when the task requires it")
          .action(async (reference: string, task: string, given: string[], options: SubmitOptions, command: Command) => {
            const unit = await resolveUnit(reference);
            const files = await Promise.all(given.map((path) => existingFile(path, rt.cwd())));
            const input = (source: SourceId, dryRun: boolean) =>
              source === "ontrack"
                ? { unit: String(unit.ontrack), task, files: files.map((file) => file.path), type: options.type, ...(options.comment ? { comment: options.comment } : {}), accept_tii_eula: Boolean(options.acceptTiiEula), dry_run: dryRun }
                : { ref: moodleRef(unit, task), files: files.map((file) => file.path), ...(options.text ? { text: options.text } : {}), final: Boolean(options.final), replace: Boolean(options.replace), accept_statement: Boolean(options.acceptStatement), dry_run: dryRun };
            // Each source that owns the task answers a dry run with its plan: the files as it will
            // take them, checked against its own rules. Nothing is sent until the gate agrees.
            const planned = await route<unknown>(unit, ["ontrack", "moodle"], options.source, task, (source) => rt.run(source, "submit", input(source, true)), (source, value) => describeSubmission(source, value));
            const plan = submissionPlan(planned.source, unit, task, files, planned.value, options);
            if (!(await rt.gate(command, plan))) return;
            rt.note(`Submitting to ${label(planned.source)}…`);
            const receipt = await rt.run(planned.source, "submit", input(planned.source, false));
            await rt.emit(command, { source: planned.source, unit: unit.unit, ...(receipt as object) });
          }),
      ),
      ["unicorn submit FIT1045 1.1P report.pdf  # an OnTrack task", 'unicorn submit FIT2094 "Assignment 2" a2.zip --final  # a Moodle assignment, for grading', "unicorn submit FIT1045 1.1P report.pdf --dry-run  # check the files, send nothing"],
    ),
    ACT,
  );

  helpSection(
    examples(
      program
        .command("download")
        .alias("dl")
        .description("Save files to disk: a task's sheet and resources, an activity's file, a thread's attachments")
        .argument("<unit>", "Unit code, e.g. FIT1045")
        .argument("[item]", "A task such as 1.1P, part of an activity or lesson name, or #N for an Ed thread. Omit for every OnTrack resource of the unit")
        .option("--to <dir>", "Folder to save into (default: here)")
        .option("--source <source>", "Where to look when two sources have it: moodle, ed or ontrack", sourceOption)
        .option("--force", "Replace files that already exist")
        .action(async (reference: string, itemArg: string | undefined, options: { to?: string; source?: SourceId; force?: boolean }, command: Command) => {
          const { unitRef, item } = splitTarget(reference, itemArg, true);
          const unit = await resolveUnit(unitRef);
          const dir = resolveLocalPath(options.to ?? ".", rt.cwd());
          const save = async (files: readonly FileBytes[]): Promise<SavedFile[]> => {
            const saved: SavedFile[] = [];
            for (const file of files) saved.push(await saveFile(file, dir, { force: Boolean(options.force) }));
            return saved;
          };
          if (!item) {
            if (unit.ontrack === undefined) throw new CliError("usage", `Name what to download from ${unit.unit}.`, `Only OnTrack offers a whole unit at once. Try \`unicorn download ${unit.unit} "ITEM"\`.`);
            rt.note(`Downloading every OnTrack resource of ${unit.unit}…`);
            const saved = await saveFileResult(await rt.run("ontrack", "unit_files", { unit: String(unit.ontrack) }), dir, { force: Boolean(options.force) });
            await rt.emit(command, { source: "ontrack", unit: unit.unit, files: saved ? [saved] : [] });
            return;
          }
          const thread = threadNumber(item);
          const found = await route<FileBytes[]>(unit, thread !== undefined ? ["ed"] : ["ontrack", "moodle", "ed"], options.source, item, (source) => collectFiles(rt, source, unit, item, thread), (source, files) => ({ source, name: `${files.length} file${files.length === 1 ? "" : "s"} for "${item}"`, detail: files.map((file) => file.name).join(", ") }));
          if (found.value.length === 0) throw new CliError("not_found", `"${item}" in ${unit.unit} has no files on ${label(found.source)}.`);
          await rt.emit(command, { source: found.source, unit: unit.unit, files: await save(found.value) });
        }),
      ["unicorn download FIT1045 1.1P  # the task sheet and its resources", 'unicorn download FIT2094 "Week 5 slides" --to ~/Units/FIT2094', "unicorn download FIT2094#42  # a thread's attachments"],
    ),
    ACT,
  );

  helpSection(
    examples(
      mutating(
        program
          .command("reply")
          .description("Reply where the conversation is: an Ed thread (#42) or an OnTrack task's comments")
          .argument("<unit>", "Unit code, e.g. FIT2094 (FIT2094#42 also works)")
          .argument("[target]", "#N for an Ed thread, or a task such as 1.1P")
          .option("-m, --message <text>", "What to say (Markdown on Ed)")
          .option("--file <path>", "Read the message from a file, or - for stdin")
          .option("--as <kind>", "Ed: answer or comment (default: answer on a question)")
          .option("--private", "Ed: visible to staff only")
          .option("--anonymous", "Ed: hide your name from other students")
          .action(async (reference: string, targetArg: string | undefined, options: MessageOptions & { as?: string; private?: boolean; anonymous?: boolean }, command: Command) => {
            const { unitRef, item } = splitTarget(reference, targetArg);
            const unit = await resolveUnit(unitRef);
            const number = threadNumber(item);
            if (options.as && !["answer", "comment"].includes(options.as)) throw new CliError("usage", "--as must be answer or comment.");
            if (number !== undefined) {
              if (unit.ed === undefined) throw new CliError("not_found", `${unit.unit} has no Ed course for this account.`);
              const thread = (await rt.run("ed", "get_course_thread", { courseId: Number(unit.ed), number })) as { id: number; title?: string; type?: string };
              const body = await messageBody(rt, options, `Reply to ${unit.unit} #${number}`);
              const plan: Plan = { action: "Reply on Ed", target: `${unit.unit} #${number} ${thread.title ?? ""}`.trim(), details: [...preview(body), ...(options.private ? ["Visible to staff only"] : ["Visible to everyone in the unit"]), ...(options.anonymous ? ["Posted anonymously"] : [])], irreversible: true };
              if (!(await rt.gate(command, plan))) return;
              const result = await rt.run("ed", "reply_thread", { threadId: thread.id, body, ...(options.as ? { as: options.as } : {}), private: Boolean(options.private), anonymous: Boolean(options.anonymous) });
              await rt.emit(command, { source: "ed", unit: unit.unit, number, ...(result as object) });
              return;
            }
            if (unit.ontrack === undefined) throw new CliError("usage", `Say which thread: \`unicorn reply ${unit.unit}#42\`.`, `\`unicorn threads ${unit.unit}\` lists them.`);
            const task = (await rt.run("ontrack", "task", { unit: String(unit.ontrack), task: item })) as Record<string, unknown>;
            const body = await messageBody(rt, options, `Comment on ${unit.unit} ${item}`);
            const plan: Plan = { action: "Comment on OnTrack", target: `${unit.unit} ${taskName(task, item)}`, details: [...preview(body), "Your tutor sees it"], irreversible: true };
            if (!(await rt.gate(command, plan))) return;
            const result = await rt.run("ontrack", "send_chat", { unit: String(unit.ontrack), task: item, message: body });
            await rt.emit(command, { source: "ontrack", unit: unit.unit, ...(result as object) });
          }),
      ),
      ['unicorn reply FIT2094#42 -m "Thanks, that fixed it."', "unicorn reply FIT1045 1.1P  # opens your editor for the comment", "unicorn reply FIT2094#42 --file answer.md --dry-run"],
    ),
    ACT,
  );

  helpSection(
    examples(
      mutating(
        program
          .command("ask")
          .description("Start a new thread on a unit's Ed forum")
          .argument("<unit>", "Unit code, e.g. FIT2094")
          .argument("<title>", "The thread title")
          .option("-m, --message <text>", "The body, in Markdown")
          .option("--file <path>", "Read the body from a file, or - for stdin")
          .option("--category <name>", "Category, as Ed shows it")
          .option("--post", "A post instead of a question")
          .option("--private", "Visible to staff only")
          .option("--anonymous", "Hide your name from other students")
          .action(async (reference: string, title: string, options: MessageOptions & { category?: string; post?: boolean; private?: boolean; anonymous?: boolean }, command: Command) => {
            const unit = await resolveUnit(reference);
            if (unit.ed === undefined) throw new CliError("not_found", `${unit.unit} has no Ed course for this account.`);
            const body = await messageBody(rt, options, `New thread in ${unit.unit}: ${title}`);
            const type = options.post ? "post" : "question";
            const plan: Plan = { action: `Post a ${type} on Ed`, target: `${unit.unit}: ${title}`, details: [...preview(body), ...(options.category ? [`Category: ${options.category}`] : []), ...(options.private ? ["Visible to staff only"] : ["Visible to everyone in the unit"]), ...(options.anonymous ? ["Posted anonymously"] : [])], irreversible: true };
            if (!(await rt.gate(command, plan))) return;
            const result = await rt.run("ed", "create_thread", { courseId: Number(unit.ed), title, body, type, ...(options.category ? { category: options.category } : {}), private: Boolean(options.private), anonymous: Boolean(options.anonymous) });
            await rt.emit(command, { source: "ed", unit: unit.unit, ...(result as object) });
          }),
      ),
      ['unicorn ask FIT2094 "Is week 7 examinable?" -m "The unit guide lists it under revision."', 'unicorn ask FIT2094 "Assignment 2 clarification" --category Assignments  # opens your editor'],
    ),
    ACT,
  );
}

interface SubmitOptions {
  source?: SourceId;
  final?: boolean;
  replace?: boolean;
  text?: string;
  acceptStatement?: boolean;
  type: string;
  comment?: string;
  acceptTiiEula?: boolean;
}

interface MessageOptions {
  message?: string;
  file?: string;
}

/** `FIT2094#42` is the unit and the thread in one word, the way Ed links are written. */
export function splitTarget(reference: string, item: string | undefined, optional = false): { unitRef: string; item: string } {
  const hash = reference.indexOf("#");
  if (hash > 0 && item === undefined) return { unitRef: reference.slice(0, hash), item: reference.slice(hash) };
  if (item === undefined && !optional) throw new CliError("usage", "Say what in the unit: `#42` for an Ed thread, or a task such as `1.1P`.");
  return { unitRef: reference, item: item ?? "" };
}

export function threadNumber(item: string): number | undefined {
  const match = /^#(\d+)$/.exec(item.trim());
  return match ? Number(match[1]) : undefined;
}

function asRows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object") : [];
}

function threadRow(thread: Record<string, unknown>): Record<string, unknown> {
  const metrics = (thread.metrics ?? {}) as Record<string, unknown>;
  return { unit: thread.unit, "#": thread.number, title: thread.title, type: thread.type, category: thread.category, replies: metrics.replyCount ?? metrics.replies ?? "", updated: typeof thread.updatedAt === "string" ? thread.updatedAt.slice(0, 10) : "" };
}

function taskName(task: Record<string, unknown>, fallback: string): string {
  return [task.abbreviation ?? fallback, task.name].filter((part) => typeof part === "string" && part).join(" ");
}

function describeItem(source: SourceId, value: unknown): Candidate {
  const record = (value ?? {}) as Record<string, unknown>;
  const item = (record.item ?? record) as Record<string, unknown>;
  const name = source === "ontrack" ? taskName(item, "task") : String(item.name ?? "activity");
  return { source, ...(typeof item.id === "number" ? { id: item.id } : {}), name, ...(typeof item.type === "string" ? { detail: item.type } : typeof item.status === "string" ? { detail: item.status } : {}) };
}

function describeSubmission(source: SourceId, value: unknown): Candidate {
  const record = (value ?? {}) as Record<string, unknown>;
  const receipt = (record.submission ?? record) as Record<string, unknown>;
  return { source, name: String(receipt.name ?? receipt.task ?? "submission"), ...(typeof receipt.due === "string" ? { detail: `due ${receipt.due}` } : typeof receipt.previous_status === "string" ? { detail: receipt.previous_status } : {}) };
}

/** The plan a person reads before a submission goes out, from the source's own dry run. */
function submissionPlan(source: SourceId, unit: UnitRow, task: string, files: readonly { path: string; bytes: number }[], dryRun: unknown, options: SubmitOptions): Plan {
  const record = (dryRun ?? {}) as Record<string, unknown>;
  const lines = files.map((file) => `${file.path}  ${humanBytes(file.bytes)}`);
  if (source === "ontrack") {
    const uploads = asRows(record.uploads);
    return {
      action: "Submit to OnTrack",
      target: `${unit.unit} ${String(record.task ?? task)}`,
      details: [
        ...(uploads.length ? uploads.map((upload, index) => `${files[index]?.path ?? upload.name}  ${humanBytes(Number(upload.bytes) || 0)}  as ${String(upload.requirement)} (${String(upload.type)})`) : lines),
        `Status: ${String(record.previous_status ?? "unknown")} becomes ${options.type}`,
        ...(options.comment ? [`Comment: ${options.comment}`] : []),
      ],
      irreversible: true,
    };
  }
  const receipt = (record.submission ?? record) as Record<string, unknown>;
  return {
    action: options.final ? "Submit to Moodle for grading" : "Save to Moodle",
    target: `${unit.unit} ${String(receipt.name ?? task)}`,
    details: [
      ...lines,
      ...(options.text ? ["Online text included"] : []),
      ...(options.replace ? ["Files already in the submission are removed first"] : []),
      ...(typeof receipt.due === "string" && receipt.due ? [`Due: ${receipt.due}`] : []),
      ...(typeof receipt.submission_status === "string" && receipt.submission_status ? [`Now: ${receipt.submission_status}`] : []),
      ...(receipt.statement_pending ? ["The site's submission statement must be accepted: add --accept-statement"] : []),
      options.final ? "Moodle treats a submission for grading as final" : "Saved as a draft where the assignment allows one; add --final to submit for grading",
    ],
    irreversible: Boolean(options.final),
  };
}

async function existingFile(given: string, cwd: string): Promise<{ path: string; bytes: number }> {
  const path = resolveLocalPath(given, cwd);
  const info = await stat(path).catch(() => undefined);
  if (!info) throw new CliError("usage", `File not found: ${given}`);
  if (!info.isFile()) throw new CliError("usage", `Not a file: ${given}`, "Zip a folder before uploading it.");
  return { path, bytes: info.size };
}

function preview(body: string): string[] {
  const lines = body.trim().split("\n");
  const shown = lines.slice(0, 6).map((line) => `> ${line.length > 100 ? `${line.slice(0, 97)}…` : line}`);
  return lines.length > 6 ? [...shown, `> … ${lines.length - 6} more line${lines.length - 6 === 1 ? "" : "s"}`] : shown;
}

/** The text of a post: a flag, a file, stdin, or the person's editor. Never an empty message. */
async function messageBody(rt: Runtime, options: MessageOptions, prompt: string): Promise<string> {
  if (options.message !== undefined && options.file !== undefined) throw new CliError("usage", "Use either --message or --file, not both.");
  let body: string | undefined = options.message;
  if (options.file === "-") {
    const chunks: Buffer[] = [];
    for await (const chunk of rt.io.stdin ?? process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    body = Buffer.concat(chunks).toString("utf8");
  } else if (options.file !== undefined) {
    body = await readFile(resolveLocalPath(options.file, rt.cwd()), "utf8").catch(() => {
      throw new CliError("usage", `File not found: ${options.file}`);
    });
  } else if (body === undefined) {
    if (!rt.interactive) throw new CliError("usage", "A message is required.", "Pass it with --message, or --file PATH (use - for stdin).");
    body = await rt.ui().editor(prompt, { extension: ".md" });
  }
  if (!body?.trim()) throw new CliError("usage", "The message is empty; nothing was sent.");
  return body.trim();
}

/** The files a download would save from one source, or `not_found` when the item is not there. */
async function collectFiles(rt: Runtime, source: SourceId, unit: UnitRow, item: string, thread: number | undefined): Promise<FileBytes[]> {
  if (source === "ontrack") {
    const id = String(unit.ontrack);
    await rt.run("ontrack", "task", { unit: id, task: item });
    const files: FileBytes[] = [];
    // A task may have a sheet, resources, both or neither; OnTrack says "has no" for the missing one.
    for (const name of ["task_sheet", "task_files"]) {
      try {
        const file = fileFromResult(await rt.run("ontrack", name, { unit: id, task: item }));
        if (file) files.push(file);
      } catch (error) {
        if (!/has no (task sheet|resources)/i.test((error as Error).message ?? "")) throw error;
      }
    }
    return files;
  }
  if (source === "moodle") {
    const file = fileFromResult(await rt.run("moodle", "file", { ref: /^\d+$/.test(item) ? Number(item) : `${unit.unit} ${item}` }));
    return file ? [file] : [];
  }
  let links: { filename?: string; url?: string; mediaType?: string }[];
  if (thread !== undefined) {
    const found = (await rt.run("ed", "get_course_thread", { courseId: Number(unit.ed), number: thread })) as { id: number };
    links = (await rt.run("ed", "list_thread_files", { threadId: found.id })) as typeof links;
  } else {
    const wanted = item.trim().toLowerCase();
    const lessons = asRows(await rt.run("ed", "list_lessons", { courseId: Number(unit.ed) })).filter((lesson) => String(lesson.title ?? "").toLowerCase().includes(wanted));
    if (lessons.length === 0) throw new CliError("not_found", `No Ed lesson in ${unit.unit} matches "${item}".`);
    if (lessons.length > 1) throw new AmbiguousError(`"${item}" matches ${lessons.length} Ed lessons in ${unit.unit}.`, lessons.slice(0, 12).map((lesson) => ({ source: "ed", id: Number(lesson.id), name: String(lesson.title) })), "Run it again with more of the lesson's title.");
    links = (await rt.run("ed", "list_lesson_files", { lessonId: Number(lessons[0]!.id) })) as typeof links;
  }
  const client = (await rt.client("ed")) as { fetchFile(url: string): Promise<Response> };
  const files: FileBytes[] = [];
  for (const link of links) {
    if (!link.url) continue;
    const response = await client.fetchFile(link.url);
    files.push({ name: link.filename ?? "download", bytes: new Uint8Array(await response.arrayBuffer()), ...(link.mediaType ? { mimeType: link.mediaType } : {}) });
  }
  return files;
}
