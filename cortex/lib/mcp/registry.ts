import addCourseSource from "./tools/add-course-source";
import checkAnswer from "./tools/check-answer";
import compareWithPrevious from "./tools/compare-with-previous";
import createCourse from "./tools/create-course";
import exportCourse from "./tools/export-course";
import generateDrill from "./tools/generate-drill";
import generateFigure from "./tools/generate-figure";
import generateMockExam from "./tools/generate-mock-exam";
import getAccountStatus from "./tools/get-account-status";
import getCourseFile from "./tools/get-course-file";
import getExercise from "./tools/get-exercise";
import getHint from "./tools/get-hint";
import getJobStatus from "./tools/get-job-status";
import getResults from "./tools/get-results";
import getSemesterOverview from "./tools/get-semester-overview";
import getStudentProfile from "./tools/get-student-profile";
import getStudyPlan from "./tools/get-study-plan";
import getWeakPoints from "./tools/get-weak-points";
import importExamCalendar from "./tools/import-exam-calendar";
import buildRevisionPage from "./tools/build-revision-page";
import listCourses from "./tools/list-courses";
import markSheetsDone from "./tools/mark-sheets-done";
import prepareCourse from "./tools/prepare-course";
import prepareSeries from "./tools/prepare-series";
import recordAttempt from "./tools/record-attempt";
import renderCheatSheet from "./tools/render-cheat-sheet";
import reportQuestion from "./tools/report-question";
import revealSolution from "./tools/reveal-solution";
import requestUpload from "./tools/request-upload";
import searchCourseMaterials from "./tools/search-course-materials";
import sendUploadChunk from "./tools/send-upload-chunk";
import setExamFormat from "./tools/set-exam-format";
import setPastExamOrder from "./tools/set-past-exam-order";
import skipExercise from "./tools/skip-exercise";
import startSession from "./tools/start-session";
import syncCourse from "./tools/sync-course";
import updateCourse from "./tools/update-course";
import updateStudentProfile from "./tools/update-student-profile";
import writeCourseFile from "./tools/write-course-file";
import type { ToolDef } from "./tool";

/**
 * REGISTRE DES OUTILS — liste explicite (le bundler de Next ne découvre pas un
 * dossier à l'exécution). Ajouter un outil = un fichier dans tools/ + une ligne
 * ici. Ordre alphabétique : `tools/list` déterministe (cache de prompt du client).
 * Les règles d'un registre sain sont vérifiées au chargement : un nom invalide
 * ou en double fait échouer le démarrage plutôt qu'un appel chez le client.
 */
const ALL: ToolDef[] = [
  addCourseSource, buildRevisionPage, checkAnswer, compareWithPrevious, createCourse, exportCourse, generateDrill, generateFigure, generateMockExam, getAccountStatus,
  getCourseFile, getExercise, getHint, getJobStatus, getResults, getSemesterOverview, getStudentProfile, getStudyPlan, getWeakPoints, importExamCalendar,
  listCourses, markSheetsDone, prepareCourse, prepareSeries, recordAttempt, renderCheatSheet, reportQuestion, requestUpload, revealSolution, searchCourseMaterials, sendUploadChunk, setExamFormat, setPastExamOrder, skipExercise,
  startSession, syncCourse, updateCourse, updateStudentProfile, writeCourseFile,
] as unknown as ToolDef[];

export function validateTools(tools: readonly ToolDef[]): ToolDef[] {
  const seen = new Set<string>();
  for (const t of tools) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(t.name)) throw new Error(`Invalid MCP tool name: ${t.name}`);
    if (seen.has(t.name)) throw new Error(`Duplicate MCP tool: ${t.name}`);
    if (!t.title || t.description.length < 40) throw new Error(`MCP tool without a title or description: ${t.name}`);
    if (!t.userSummary) throw new Error(`MCP tool without a student-facing summary: ${t.name}`);
    const hints = t.annotations as Record<string, unknown> | undefined;
    for (const h of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
      if (typeof hints?.[h] !== "boolean") throw new Error(`MCP tool without an explicit ${h} annotation: ${t.name}`);
    }
    seen.add(t.name);
  }
  return [...tools].sort((a, b) => a.name.localeCompare(b.name));
}

export const TOOLS: readonly ToolDef[] = validateTools(ALL);
