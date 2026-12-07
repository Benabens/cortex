/**
 * UN AUTRE PROCESS qui signale l'échec d'un job (un worker repris après une coupure, la pompe du
 * serveur) : tests/sentry-echecs le lance sur la même base pour prouver que le dédoublonnage par
 * job tient d'un process à l'autre. Transport Sentry factice ; imprime le nombre d'événements partis.
 *
 * Arguments : <compte> <cours> <id du job> <code>
 */
const [user, course, jobId, code] = process.argv.slice(2);

(async () => {
  let sent = 0;
  const { initErrorTracking, flushErrorTracking } = await import("../../lib/observability");
  await initErrorTracking({ load: async () => ({ init: () => {}, captureException: () => { sent++; }, flush: async () => true }) });
  const { ensureCoursesLoaded } = await import("../../lib/courses");
  await ensureCoursesLoaded();
  const { runWithUser } = await import("../../db/context");
  const { runWithCourse } = await import("../../db/client");
  const { setCurrentJob } = await import("../../lib/billing/usage-context");
  const { reportFailure } = await import("../../lib/failure-report");
  setCurrentJob(jobId, "qcm");
  await runWithUser(user, () => runWithCourse(course, async () => {
    reportFailure({ failure: "generation_degraded", level: "warning", code });
  }));
  await flushErrorTracking();
  console.log(JSON.stringify({ sent }));
  process.exit(0);
})();
