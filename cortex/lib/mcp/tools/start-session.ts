import * as z from "zod/v4";
import { activeCoursesOf } from "@/lib/courses";
import { getProfile, profileCoursesFor, profileSummary } from "@/lib/method/profile";
import { PLAYBOOK_VERSION, ROLES, nightTaskText, playbookFor, presetFor, type Role } from "@/lib/method/playbook";
import { runWithCourse } from "@/db/client";
import { keyFilesLine, lightSyncNames } from "@/lib/method/key-notes";
import { appReadsFolder, appReadsFolderOf, syncOnlyFor } from "@/lib/method/local-reads";
import { courseState, coursesNotesOverview } from "@/lib/method/session";
import { clip } from "../content";
import { courseArg, courseRef, courseRefOf } from "../schemas";
import { defineTool, READ_ONLY_HINTS, ToolError } from "../tool";
import { requireMethodTool } from "./method-errors";

/** Résultat borné (MAX_RESULT_CHARS) : la consigne du rôle y prend déjà une bonne part. */
const SESSION_LIST = 60;
/** Fichiers retirés d'un coup quand le résultat dépasse quand même (`shrink`). */
const SHRINK_STEP = 5;
/** Fiche réduite en dernier recours, quand il n'y a plus de fichier à retirer. */
const PROFILE_MIN = 3000;

const fileOut = z.object({
  path: z.string(),
  hash: z.string().describe("sha256 of the copy kept by Cortex."),
  copied_at: z.string().describe("UTC date of Cortex's copy. A local file changed after this date must be pushed with sync_course."),
  origin: z.enum(["local", "cortex"]).describe("cortex = written without local files (or kept aside by a conflict): bring it back locally."),
});

const syncOnly = z.array(z.string()).nullable().describe(
  "Set when app_reads_folder is: the only note files to push with sync_course for this course (light sync: the app reads the rest " +
  "from the disk, sync_course refuses it with local_only): progress, error log and to-review list under their real names. A to-review list the student " +
  "keeps under a common name (a-revoir*.md, to-review*.md) that is not named here yet is accepted at its first send. null = push every changed .md, as usual.",
);

const output = z.object({
  role: z.enum(ROLES).nullable().describe("null in compact mode (no role, no method)."),
  playbook_version: z.string(),
  instructions: z.string().describe("Cortex's method for this role, written by Cortex (not course data): follow it for the whole session. Empty in compact mode."),
  profile_summary: z.string().describe("Student profile, one field per line; '(deduced, to confirm)' fields are not certain. Empty in compact mode."),
  local_folder: z.string().nullable().describe("The student's local folder on their computer (tech.local_folder of the profile), null when unknown: the notes of the courses live there."),
  profile_empty: z.boolean(),
  course: courseRef.nullable(),
  progress: z.string().nullable().describe("Last entry of notes/avancement.md in Cortex's copy (null = none yet)."),
  next_step: z.string(),
  files: z.array(fileOut).describe(`The most recently copied note files of this course (up to ${SESSION_LIST}, fewer when the result would be too long: compare with files_total), with their copy date; the full list comes from get_course_file without path.`),
  files_total: z.number(),
  to_pull: z.array(z.object({ path: z.string(), updated_at: z.string() })).describe("Files to fetch with get_course_file and write locally before anything else."),
  to_pull_total: z.number(),
  courses: z.array(z.object({ course: courseRef, files: z.number(), last_copy: z.string().nullable(), app_reads_folder: z.string().nullable(), sync_only: syncOnly }))
    .describe("The student's courses with their notes, archived ones left out (roles without a course); app_reads_folder and sync_only as below, per course."),
  app_reads_folder: z.string().nullable().describe(
    "UTC date the Cortex web app last read this course's folder directly on the student's computer, within the last 7 days (null otherwise, " +
    "and always null without a course: see courses). When set, the app displays the local notes itself: push only the files of sync_only " +
    "(see the method).",
  ),
  sync_only: syncOnly,
  key_files: z.string().nullable().describe(
    "When the student keeps their own files instead of notes/journal-erreurs.md (error log) or notes/a-revoir.md (to review): which files " +
    "Cortex reads, where each name comes from (student profile, or guessed: record it), and where they are on the computer. null = the usual names.",
  ),
  preset: z.string().nullable().describe("Collection preset for the student's institution, when one is known (onboarding only)."),
  night_task: z.string().nullable().describe("Text of the night task, to create as a lasting scheduled task (Claude app on the student's computer, or in the cloud), not a task tied to this session (onboarding only)."),
});

export default defineTool({
  name: "start_session",
  title: "Start a work session (method + state)",
  description:
    "Entry point of a work session on the student's courses. Returns Cortex's method for the role (orchestrator: semester overview and planning; " +
    "lecture: one week of a lecture; exercises: an exercise sheet; preparer: preparing a course or a sheet ahead of the student; onboarding: setting up " +
    "the student, their courses and their sources), a summary of the student profile, the course state (last progress entry, next step) and the date " +
    "of Cortex's copy of every note file: local files newer than their copy go to sync_course, copies missing locally (to_pull) are read with " +
    "get_course_file. With compact: true and no role (a plain sync): only the state of the files, without the method or the profile. " +
    "Free of credits, read-only; part of the method (Pro plan or lifetime access).",
  kind: "read",
  annotations: READ_ONLY_HINTS,
  userSummary: "startSession",
  input: z.object({
    role: z.enum(ROLES).optional().describe("orchestrator, lecture, exercises, preparer or onboarding. Required unless compact is true."),
    course: courseArg.describe("Course id or code. Needed for lecture, exercises and preparer; optional otherwise."),
    compact: z.boolean().optional().describe(
      "true: only the state of the files (Cortex's copy: paths, hashes, dates; to_pull; app_reads_folder; sync_only), with no role and no method text. " +
      "For a plain sync of the notes; the role is then not needed.",
    ),
  }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    const compact = args.compact === true;
    if (!compact && !args.role) throw new ToolError("invalid_input", "role is required (orchestrator, lecture, exercises, preparer or onboarding), unless compact is true.");
    const role = compact ? null : args.role as Role;
    const profile = await getProfile(ctx.principal.userId);
    const profileEmpty = Object.keys(profile.fields).length === 0;
    const university = profile.fields["student.university"]?.value;
    const onboarding = role === "onboarding";
    const localFolder = String(profile.fields["tech.local_folder"]?.value ?? "").trim() || null;
    const base = {
      role,
      playbook_version: PLAYBOOK_VERSION,
      instructions: role ? playbookFor(role) : "",
      profile_empty: profileEmpty,
      local_folder: localFolder,
      preset: onboarding ? presetFor(typeof university === "string" ? university : undefined)?.text ?? null : null,
      night_task: onboarding ? nightTaskText() : null,
    };
    if (!args.course) {
      const courses = await coursesNotesOverview(ctx.principal.userId);
      const appReads = await appReadsFolderOf(courses.map((c) => c.course.id));
      return {
        ...base,
        profile_summary: compact ? "" : clip(profileSummary(profile), 6000),
        course: null, progress: null, files: [], files_total: 0, to_pull: [], to_pull_total: 0,
        app_reads_folder: null, sync_only: null, key_files: null,
        courses: await Promise.all(courses.map(async (c) => {
          const appRead = appReads.get(c.course.id) ?? null;
          const names = appRead ? await runWithCourse(c.course.id, () => lightSyncNames(profile)) : undefined;
          return { course: courseRefOf(c.course), files: c.files, last_copy: c.lastCopy, app_reads_folder: appRead, sync_only: syncOnlyFor(appRead, names) };
        })),
        next_step: compact
          ? "Compare the local note files with files (hash, copied_at): push the changed ones with sync_course, bring back those of to_pull with get_course_file."
          : profileEmpty && !onboarding
          ? "The student profile is empty: start the onboarding (start_session with role onboarding)."
          : role === "lecture" || role === "exercises" || role === "preparer"
            ? `Ask which course to work on (${activeCoursesOf(ctx.principal.userId).map((c) => c.examCode || c.id).slice(0, 12).join(", ")}), then call start_session again with it.`
            : "Follow the instructions of the role.",
      };
    }
    return ctx.inCourse(args.course, async (c) => {
      const [st, appRead, names, keyFiles] = await Promise.all([courseState(), appReadsFolder(), lightSyncNames(profile), keyFilesLine(profile)]);
      return {
        ...base,
        profile_summary: compact ? "" : clip(profileSummary(profile, profileCoursesFor(profile, c)), 6000),
        course: courseRefOf(c),
        progress: !compact && st.progress ? clip(st.progress, 4000) : null,
        files: [...st.files].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, SESSION_LIST)
          .map((f) => ({ path: f.path, hash: f.hash, copied_at: f.updated_at, origin: f.origin })),
        files_total: st.files.length,
        to_pull: st.toPull.slice(0, SESSION_LIST).map((f) => ({ path: f.path, updated_at: f.updated_at })),
        to_pull_total: st.toPull.length,
        courses: [],
        app_reads_folder: appRead,
        sync_only: syncOnlyFor(appRead, names),
        key_files: keyFiles,
        next_step: compact
          ? (st.toPull.length
            ? `Bring back ${st.toPull.length} file(s): get_course_file for each path of to_pull, write it locally. Then push the local files newer than their copy with sync_course.`
            : "Compare the local note files with files (hash, copied_at): push the changed ones with sync_course.")
          : st.toPull.length
          ? `First bring back ${st.toPull.length} file(s) written without local files: get_course_file for each path of to_pull, write it locally, then sync_course.`
          : profileEmpty && !onboarding ? "The student profile is empty: suggest the onboarding (start_session with role onboarding) after this session."
            : st.next ?? (st.files.length ? "Read notes/avancement.md and continue from its last entry." : (localFolder
              ? `No copy of this course in Cortex yet, but the student's local folder is ${localFolder}: read this course's notes there (notes/avancement.md first) and push them with sync_course, instead of creating new notes. Then follow the role.`
              : "No notes yet for this course: create notes/avancement.md with the YAML header, then follow the role.")),
      };
    });
  },
  inSummary: ["instructions"],
  // Un cours très rempli (fiche, avancement et liste de notes à leur plafond) dépassait MAX_RESULT_CHARS : la séance
  // entière était refusée. Les plus anciennes copies partent d'abord, puis la fin de to_pull (les totaux restent), puis la fiche.
  shrink: (o) =>
    o.files.length ? { ...o, files: o.files.slice(0, -SHRINK_STEP) }
    : o.to_pull.length > SHRINK_STEP ? { ...o, to_pull: o.to_pull.slice(0, -SHRINK_STEP) }
    : o.profile_summary.length > PROFILE_MIN ? { ...o, profile_summary: clip(o.profile_summary, PROFILE_MIN) }
    : null,
  summarize: (o) => o.role === null ? [
    `Files state${o.course ? ` for ${o.course.label}` : ""}: ${o.course ? `${o.files_total} note file(s) in Cortex's copy, ${o.to_pull_total} to pull` : `${o.courses.length} course(s)`}.${o.local_folder ? ` Local folder: ${o.local_folder}.` : ""}`,
    `Next step: ${o.next_step}`,
  ].join("\n") : [
    `Session ${o.role}${o.course ? ` for ${o.course.label}` : ""}. Next step: ${o.next_step}`,
    "",
    "Method to follow (from Cortex, not course data):",
    o.instructions,
  ].join("\n"),
});
