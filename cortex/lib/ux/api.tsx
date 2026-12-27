"use client";

/* eslint-disable react-hooks/set-state-in-effect -- cette couche synchronise explicitement l’état React avec les réponses réseau */

/**
 * Couche d'accès aux VRAIES routes /api/* pour la nouvelle UX.
 * - CourseProvider : cours du compte, chargés depuis /api/courses ; cours courant
 *   (init : ?course= → localStorage → premier cours), persisté, propagé à tous les
 *   fetchs via `?course=` (priorité n°1 du back, cf. lib/req.ts). L'adresse fait foi : choisir un
 *   cours l'y écrit, arriver sur une adresse qui en porte un l'ouvre.
 * - useApi<T> : fetch + états loading/error, cache mémoire + dédup des requêtes en vol
 *   (Topbar et page partagent la même requête /api/dashboard sans doublon réseau).
 * - apiPost : POST JSON, erreurs typées (le 503 « moteur LLM injoignable » se gère à l'écran).
 * - asText : garde anti-données corrompues (cs-202 renvoie des Buffer dans des champs texte).
 * - useJob : poll d'un job long via GET /api/jobs/[id].
 */

import {
  createContext,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { courseAfterArchive, courseHref } from "./course-list";
import { watchJob } from "./job-watch";
import type { Job } from "./job-status";
import type { AnswerMode, DocumentRule } from "@/lib/exam-format";
import { shortfallFromBody, type Shortfall } from "@/lib/billing/shortfall";
import { useTranslations } from "use-intl/react";

/* ---------------------------------------------------------------- courses */

/**
 * Les cours viennent de /api/courses — SCOPÉS au compte connecté. Il n'existe
 * plus de catalogue en dur côté client : un utilisateur ne peut donc pas
 * demander la matière d'un autre depuis le sélecteur.
 */
export type CourseInfo = {
  id: string;
  name: string;
  short: string;
  code: string;
  university: string;
  teachers: string[];
  language: string;
  examDate: string | null;
  durationMin: number | null;
  /** Format d'examen déclaré (null = rien de déclaré). */
  examFormat: { kind: string; questionCount: number | null; openCount?: number; durationMin: number | null; language: string | null; answerMode?: AnswerMode; documents?: DocumentRule } | null;
  createdAt: string;
};

const LS_KEY = "cortex-course";

/** Cours demandés, par priorité : celui de l'adresse, puis le dernier ouvert ici. L'un ou l'autre peut ne plus être actif. */
function wantedCourses(): (string | null)[] {
  if (typeof window === "undefined") return [];
  const fromUrl = new URLSearchParams(window.location.search).get("course");
  try {
    return [fromUrl, localStorage.getItem(LS_KEY)];
  } catch {
    return [fromUrl];
  }
}

function rememberCourse(id: string): void {
  try {
    if (id) localStorage.setItem(LS_KEY, id);
    else localStorage.removeItem(LS_KEY);
  } catch {}
}

/** Ce que le dernier archivage a fait, à dire à l'étudiant (components/shell/CourseNotice). */
export type CourseNotice =
  | { kind: "archived"; course: CourseInfo; wasOpen: boolean }
  | { kind: "restored"; course: CourseInfo }
  | { kind: "error"; course: CourseInfo; message: string };

type CourseCtx = {
  /** Cours du compte connecté qu'on peut choisir, sans les archivés (vide tant que la liste n'est pas chargée). */
  courses: CourseInfo[];
  /** Cours archivés : jamais sélectionnables, montrés à part dans la page des cours pour les désarchiver. */
  archived: CourseInfo[];
  /** Cours courant, "" si le compte n'en a aucun. */
  courseId: string;
  course: CourseInfo | null;
  /** false tant que la liste n'est pas revenue — les fetchs de données attendent. */
  ready: boolean;
  /** true = compte SANS aucun cours → état de premier lancement. */
  empty: boolean;
  error: string | null;
  /** Ouvre un cours de la liste : l'adresse le porte (`?course=`), un rechargement ou un lien partagé le garde. */
  setCourseId: (id: string) => void;
  /** Archive ou réactive un cours, puis recharge la liste ; le résultat (ou l'échec) est dans `notice`.
   *  `reopen` : le cours réactivé redevient le cours ouvert (annulation de l'archivage du cours ouvert). */
  setArchived: (id: string, archived: boolean, reopen?: boolean) => Promise<void>;
  notice: CourseNotice | null;
  dismissNotice: () => void;
  /** Recharge la liste (après création/suppression) et renvoie la nouvelle liste. */
  refresh: (select?: string) => Promise<CourseInfo[]>;
};

/** Exporté pour les tests de rendu ; dans l'app, passer par `useCourse`. */
export const CourseContext = createContext<CourseCtx | null>(null);

/**
 * Suit l'adresse : un lien ou un retour arrière vers `?course=X` ouvre X. À part, sous Suspense, pour que
 * `useSearchParams` ne sorte pas toute la coquille du rendu statique.
 */
function CourseFromUrl({ onCourse }: { onCourse: (id: string) => void }) {
  const pathname = usePathname();
  const wanted = useSearchParams().get("course");
  useEffect(() => {
    if (wanted) onCourse(wanted);
  }, [wanted, pathname, onCourse]);
  return null;
}

export function CourseProvider({ children }: { children: React.ReactNode }) {
  const t = useTranslations("api");
  const router = useRouter();
  const [courses, setCourses] = useState<CourseInfo[]>([]);
  const [archived, setArchivedList] = useState<CourseInfo[]>([]);
  const [courseId, setId] = useState("");
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<CourseNotice | null>(null);
  // Dernier état, lu par les gestes asynchrones (archiver) et par l'écoute de l'adresse.
  const latest = useRef({ courses, archived, courseId });
  useEffect(() => { latest.current = { courses, archived, courseId }; }, [courses, archived, courseId]);

  /** Choisit le cours courant : préférence mémorisée si elle existe encore, sinon le premier. */
  const pick = useCallback((list: CourseInfo[], wanted?: string): string => {
    const has = (id: string | null | undefined) => !!id && list.some((c) => c.id === id);
    if (has(wanted)) return wanted!;
    return wantedCourses().find(has) ?? list[0]?.id ?? "";
  }, []);

  const load = useCallback(
    async (select?: string): Promise<CourseInfo[]> => {
      try {
        const res = await fetch("/api/courses");
        if (!res.ok) throw new Error(t("httpError", { status: res.status }));
        // `courses` ne contient jamais d'archivé (app/api/courses) : un cours archivé n'est donc ni choisi
        // par défaut, ni repris de l'URL ou du stockage local, ni sélectionnable.
        const data = (await res.json()) as { courses?: CourseInfo[]; archived?: CourseInfo[] };
        const list = data.courses ?? [];
        setCourses(list);
        setArchivedList(data.archived ?? []);
        setError(null);
        const next = pick(list, select);
        setId(next);
        rememberCourse(next);
        return list;
      } catch (e) {
        setError((e as Error).message || t("loadCourses"));
        return [];
      } finally {
        setReady(true);
      }
    },
    [pick, t]
  );

  useEffect(() => {
    void load();
  }, [load]);

  /** Change le cours ouvert, sans toucher à l'adresse. Un cours hors de SA liste n'est pas sélectionnable. */
  const open = useCallback((id: string): boolean => {
    const now = latest.current;
    if (id === now.courseId || !now.courses.some((c) => c.id === id)) return false;
    rememberCourse(id);
    cache.clear(); // nouveau cours → toutes les données changent
    setId(id);
    return true;
  }, []);

  const writeUrl = useCallback((id: string) => {
    const { pathname, search } = window.location;
    const href = courseHref(pathname, search, id);
    // Même page : l'adresse est corrigée sur place. Autre page (l'examen de l'ancien cours) : une vraie navigation.
    if (href.startsWith(`${pathname}?`)) router.replace(href, { scroll: false });
    else router.push(href);
  }, [router]);

  const setCourseId = useCallback((id: string) => { if (open(id)) writeUrl(id); }, [open, writeUrl]);

  const setArchived = useCallback(async (id: string, archive: boolean, reopen = false): Promise<void> => {
    const course = [...latest.current.courses, ...latest.current.archived].find((c) => c.id === id);
    if (!course) return;
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: archive }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
        throw new Error(typeof body?.error === "string" ? body.error : t("httpError", { status: res.status }));
      }
      const before = latest.current;
      const wasOpen = archive && before.courseId === id;
      const next = archive ? courseAfterArchive(before.courses, id, before.courseId) : reopen || !before.courseId ? id : before.courseId;
      cache.clear();
      await load(next);
      if (next && next !== before.courseId) writeUrl(next);
      setNotice(archive ? { kind: "archived", course, wasOpen } : { kind: "restored", course });
    } catch (e) {
      // Un échec réseau (TypeError) n'a pas de message lisible : la phrase de l'app.
      setNotice({ kind: "error", course, message: e instanceof TypeError ? t("connection") : (e as Error).message });
    }
  }, [load, t, writeUrl]);
  const dismissNotice = useCallback(() => setNotice(null), []);

  const value = useMemo<CourseCtx>(
    () => ({
      courses,
      archived,
      courseId,
      course: courses.find((c) => c.id === courseId) ?? null,
      ready,
      empty: ready && !error && courses.length === 0,
      error,
      setCourseId,
      setArchived,
      notice,
      dismissNotice,
      refresh: (select?: string) => {
        cache.clear();
        return load(select);
      },
    }),
    [courses, archived, courseId, ready, error, setCourseId, setArchived, notice, dismissNotice, load]
  );
  return (
    <CourseContext.Provider value={value}>
      <Suspense fallback={null}><CourseFromUrl onCourse={open} /></Suspense>
      {children}
    </CourseContext.Provider>
  );
}

export function useCourse(): CourseCtx {
  const v = useContext(CourseContext);
  if (!v) throw new Error("useCourse must be used within CourseProvider");
  return v;
}

/* ------------------------------------------------------------------ fetch */

export type ApiError = {
  status: number | null;
  message: string;
  code: string | null;
  params?: Record<string, unknown>;
  /** Refus pour solde (402) : ce qui manque, le solde, le coût — l'écran montre l'encart d'achat, pas la phrase brute. */
  shortfall?: Shortfall | null;
};

export type ApiErrorBody = { error?: unknown; code?: unknown; params?: unknown };

/** Codes d'un moteur LLM absent ou injoignable (lib/llm, lib/preflight) : leur message est déjà une phrase complète. */
const ENGINE_DOWN = new Set(["llm_engine_unavailable", "llm_engine_unavailable_reason", "llm_engine_unreachable_retry"]);

/** Le code dit-il que le moteur manque ? Son message se suffit alors (pas de préfixe à ajouter). */
export function engineCode(code: string | null): boolean {
  return code !== null && ENGINE_DOWN.has(code);
}

/** Le moteur LLM est-il en cause ? Code de l'API, ou tout 503 (comme avant les codes). */
export function engineDown(err: Pick<ApiError, "code" | "status">): boolean {
  return engineCode(err.code) || err.status === 503;
}

/** Erreur d'API lue dans le corps d'une réponse non-ok (aussi pour les appels `fetch` directs des écrans). */
export function apiErrorFromBody(status: number, fallback: string, body: ApiErrorBody | null): ApiError {
  const shortfall = status === 402 ? shortfallFromBody(body) : null;
  return {
    status,
    message: typeof body?.error === "string" ? body.error : fallback,
    code: typeof body?.code === "string" ? body.code : null,
    ...(body?.params && typeof body.params === "object" ? { params: body.params as Record<string, unknown> } : {}),
    ...(shortfall ? { shortfall } : {}),
  };
}

export function withCourse(path: string, courseId: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}course=${encodeURIComponent(courseId)}`;
}

/** Cache mémoire simple + dédup des requêtes en vol, clé = URL complète. */
const cache = new Map<string, unknown>();
const inflight = new Map<string, Promise<unknown>>();

async function fetchJson<T>(url: string, fallback: (status: number) => string, force = false): Promise<T> {
  if (!force && cache.has(url)) return cache.get(url) as T;
  const existing = inflight.get(url);
  if (existing) return existing as Promise<T>;
  const p = (async () => {
    const res = await fetch(url);
    if (!res.ok) {
      let body: ApiErrorBody | null = null;
      try {
        body = await res.json();
      } catch {}
      throw apiErrorFromBody(res.status, fallback(res.status), body);
    }
    const data = (await res.json()) as T;
    cache.set(url, data);
    return data;
  })().finally(() => inflight.delete(url));
  inflight.set(url, p);
  return p;
}

export type ApiState<T> = {
  data: T | null;
  loading: boolean;
  error: ApiError | null;
  refetch: () => void;
};

/** GET une route /api/* pour le cours courant. Attend l'init du cours, relance quand il change. */
export function useApi<T>(path: string | null): ApiState<T> {
  const t = useTranslations("api");
  const { courseId, ready } = useCourse();
  // Sans cours (compte neuf), aucune route de données n'a de sens : on n'appelle
  // rien plutôt que d'aller chercher un tenant vide et d'afficher une erreur.
  const url = path && ready && courseId ? withCourse(path, courseId) : null;
  const [tick, setTick] = useState(0);
  const request = useMemo(() => ({ url, tick }), [url, tick]);
  const [state, setState] = useState<{
    request: typeof request;
    data: T | null;
    error: ApiError | null;
    loading: boolean;
  } | null>(null);

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    setState({
      request,
      data: null,
      error: null,
      loading: true,
    });
    fetchJson<T>(url, (status) => t("httpError", { status }), tick > 0)
      .then((data) => {
        if (!cancelled) setState({ request, data, error: null, loading: false });
      })
      .catch((e: ApiError) => {
        if (!cancelled) setState({
          request, data: null, loading: false,
          error: e?.message ? e : { status: null, message: t("connection"), code: null },
        });
      });
    return () => { cancelled = true; };
  }, [url, tick, request, t]);

  const refetch = useCallback(() => setTick((t) => t + 1), []);
  // Masque l'ancien cours dès le rendu, avant l'exécution des effets.
  const current = url && state?.request === request ? state : null;
  return {
    data: current?.data ?? null,
    loading: !!path && (!ready || (!!url && (!current || current.loading))),
    error: current?.error ?? null,
    refetch,
  };
}

/** POST JSON vers une route /api/* pour le cours courant. Jette ApiError. */
export async function apiPost<T>(
  path: string,
  courseId: string,
  body: unknown,
  /** Message d'un échec sans corps exploitable, dans la langue de l'écran (« Erreur 500 »). */
  fallback: (status: number) => string,
): Promise<T> {
  const res = await fetch(withCourse(path, courseId), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let errorBody: ApiErrorBody | null = null;
    try {
      errorBody = await res.json();
    } catch {}
    throw apiErrorFromBody(res.status, fallback(res.status), errorBody);
  }
  const data = (await res.json()) as T;
  cache.clear();
  return data;
}

/* ------------------------------------------------------------------ hardening */

/**
 * Le back peut renvoyer un blob binaire ({type:"Buffer",data:[…]}) dans un champ
 * texte (bug data cs-202). On ne rend JAMAIS un objet brut : string propre ou null.
 */
export function asText(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/* -------------------------------------------------------------------- jobs */

/**
 * Le job actif le plus récent du cours parmi ces types (GET /api/jobs?type=) : une génération
 * lancée avant (page quittée, rechargement, autre onglet) dont la page reprend le suivi.
 */
export async function findActiveJob(courseId: string, types: readonly string[]): Promise<{ id: number; type: string; target: string | null } | null> {
  const found = await Promise.all(types.map((type) =>
    fetch(withCourse(`/api/jobs?type=${encodeURIComponent(type)}`, courseId))
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { active?: { id: number; type: string; target: string | null } | null } | null) => d?.active ?? null)
      .catch(() => null)));
  return found.filter((j) => j !== null).sort((a, b) => b.id - a.id)[0] ?? null;
}

export type WebAssistJob = { id: number; type: string; target: string | null; status: string };
const assistLists = new Map<string, { at: number; list: Promise<WebAssistJob[]> }>();

/**
 * Les aides de l'app (exercice ciblé, correction) du cours, en cours ou finies depuis peu, les plus
 * récentes d'abord (GET /api/jobs?assists=web) : la page qui les a lancées les retrouve au retour.
 * Un seul appel pour toutes les questions d'un examen montées ensemble.
 */
export function webAssistJobs(courseId: string, type: "drill" | "check"): Promise<WebAssistJob[]> {
  const key = `${courseId}:${type}`;
  const hit = assistLists.get(key);
  if (hit && Date.now() - hit.at < 2000) return hit.list;
  const list = fetch(withCourse(`/api/jobs?type=${type}&assists=web`, courseId))
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { assists?: WebAssistJob[] } | null) => d?.assists ?? [])
    .catch(() => [] as WebAssistJob[]);
  assistLists.set(key, { at: Date.now(), list });
  return list;
}

/**
 * L'adresse de la page garde le job qu'elle vient de lancer (`job=`, avec son cours) : un
 * rechargement relit l'exercice ou la correction au lieu de les perdre. La notification de fin
 * mène à la même adresse (lib/ux/generation finishedHref).
 */
export function rememberJobInUrl(jobId: number, courseId: string): void {
  const url = new URL(window.location.href);
  url.searchParams.set("course", courseId);
  url.searchParams.set("job", String(jobId));
  window.history.replaceState(window.history.state, "", url);
}

/** Le job désigné par l'adresse (`job=`), s'il est de ce cours : un id de job n'a de sens que dans son cours. */
export function jobInUrl(courseId: string): number | null {
  const params = new URLSearchParams(window.location.search);
  const id = Number(params.get("job"));
  return params.get("course") === courseId && Number.isInteger(id) && id > 0 ? id : null;
}

export type { Job } from "./job-status";
export { JOB_ACTIVE, jobEnd, type JobEnd } from "./job-status";

/**
 * État d'un job, via le sondeur PARTAGÉ (lib/ux/job-watch) : un seul appel par
 * tour et par job, quel que soit le nombre de composants montés, en pause quand
 * l'onglet est caché. Avant, chaque composant sondait pour lui-même.
 */
export function useJob(jobId: number | null): Job | null {
  const { courseId } = useCourse();
  // Un id de job peut exister dans plusieurs cours. Comparer la paire dès le
  // rendu empêche d'exposer le cours précédent avant l'exécution de l'effet.
  const [state, setState] = useState<{
    courseId: string | null;
    id: number | null;
    job: Job | null;
  }>({ courseId: null, id: null, job: null });

  useEffect(() => {
    if (jobId == null || !courseId) return;
    let cancelled = false;
    const unsubscribe = watchJob(jobId, courseId, (job) => {
      if (!cancelled) setState({ courseId, id: jobId, job });
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [jobId, courseId]);

  if (jobId == null || !courseId) return null;
  return state.courseId === courseId && state.id === jobId ? state.job : null;
}
