"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { CortexMark, MARK_NODE } from "@/components/shell/CortexMark";
import { Wordmark } from "@/components/shell/Logo";
import { Button } from "@/components/ui/Button";
import { ProgressBar } from "@/components/ui/primitives";
import { MCP_CHATGPT_PLUGIN_URL, MCP_CLAUDE_DIRECTORY_URL } from "@/lib/mcp/identity";
import { offersConsentPatch, postRelancesPatch, useRecordTimeZone } from "@/lib/relances/student-client";
import { OffersConsent } from "./OffersConsent";
import s from "./intro.module.css";

type Screen = "welcome" | "choose" | "connect" | "start";
type Assistant = "claude" | "chatgpt";
type Path = "mcp" | "app";
type CopyState = "idle" | "done" | "manual";

const ASSISTANT_LABEL: Record<Assistant, string> = {
  // i18n-allow: noms de marque
  claude: "Claude",
  // i18n-allow: noms de marque
  chatgpt: "ChatGPT",
};

const RING = "M235.9 158A112 112 0 1 1 128 16L128 58A70 70 0 1 0 191.2 158Z";

/**
 * Un texte à copier (l'adresse du connecteur, le premier message) : presse-papiers, ou à défaut le texte
 * est sélectionné pour une copie à la main ; le résultat est annoncé au lecteur d'écran. `copyName` :
 * nom du bouton tant qu'il n'a pas servi (il contient le mot visible « Copier »).
 */
function CopyField({ id, text, label, copyName, className }: {
  id: string;
  text: string;
  label: string;
  copyName?: string;
  className?: string;
}) {
  const t = useTranslations("intro");
  const [state, setState] = useState<CopyState>("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("done");
    } catch {
      const el = document.getElementById(id);
      if (el) {
        const range = document.createRange();
        range.selectNodeContents(el);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      }
      setState("manual");
    }
  };
  return (
    <div className={className ? `${s.url} ${className}` : s.url} role="group" aria-label={label}>
      <span id={id} className={s.address}>{text}</span>
      <Button type="button" size="sm" className="min-w-[4.75rem]" onClick={() => void copy()} aria-label={state === "done" ? undefined : copyName}>
        {state === "done" ? t("copied") : t("copy")}
      </Button>
      <span className="sr-only" aria-live="polite">{state === "done" ? t("copied") : state === "manual" ? t("copyManual") : ""}</span>
    </div>
  );
}

/** Un moment de l'intro, enregistré sur le compte (POST /api/account/intro) ; jamais bloquant. */
async function record(event: "shown" | "completed" | "skipped", path?: Path): Promise<void> {
  try {
    await fetch("/api/account/intro", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(path ? { event, path } : { event }),
      keepalive: true,
    });
  } catch { /* l'intro ne doit jamais coincer l'étudiant */ }
}

export function IntroFlow({ name, mcpUrl, links }: {
  name: string | null;
  mcpUrl: string | null;
  links: Record<Assistant, string>;
}) {
  const t = useTranslations("intro");
  const router = useRouter();
  const [screen, setScreen] = useState<Screen>("welcome");
  const [assistant, setAssistant] = useState<Assistant>("claude");
  const [leaving, setLeaving] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shown = useRef(false);
  const firstScreen = useRef(true);
  // Offres : jamais pré-cochée ; rien n'est écrit tant qu'elle n'a pas été cochée.
  const [offers, setOffers] = useState(false);
  const offersEverChecked = useRef(false);
  const offersQueue = useRef<Promise<unknown>>(Promise.resolve()); // un envoi à la fois : le serveur garde le dernier clic
  // Fuseau du navigateur : enregistré sans rien demander (le moteur retombe sur Paris sans lui).
  useRecordTimeZone(null);

  // Sans connecteur (MCP coupé sur l'instance), il n'y a pas de choix à proposer : l'app directement.
  const total = mcpUrl ? 3 : 1;
  const current = screen === "welcome" ? 1 : screen === "choose" ? 2 : 3;
  // Dernière étape (branché, ou « Continuer quand même ») : partir d'ici, c'est avoir terminé par le connecteur.
  const afterConnect = screen === "start";

  useEffect(() => {
    if (shown.current) return;
    shown.current = true;
    void record("shown");
  }, []);

  // Chaque écran annonce son titre : le focus y va (le premier aussi, la page entière est neuve).
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: !firstScreen.current });
    firstScreen.current = false;
    if (screen !== "welcome") window.scrollTo(0, 0);
  }, [screen]);

  const leave = useCallback(async (event: "completed" | "skipped", path: Path | undefined, to: string) => {
    if (leaving) return;
    setLeaving(true);
    // Attendu avant de partir : l'accueil relit l'état et ne doit pas renvoyer ici.
    await record(event, path);
    router.replace(to);
  }, [leaving, router]);

  const skip = useCallback(
    () => void (afterConnect ? leave("completed", "mcp", "/") : leave("skipped", undefined, "/")),
    [leave, afterConnect],
  );
  const startInApp = useCallback(() => void leave("completed", "app", "/cours/nouveau"), [leave]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      skip();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [skip]);

  const changeOffers = (checked: boolean) => {
    setOffers(checked);
    const patch = offersConsentPatch(checked, offersEverChecked.current);
    if (checked) offersEverChecked.current = true;
    if (patch) offersQueue.current = offersQueue.current.then(() => postRelancesPatch(patch));
  };

  const next = () => {
    if (!mcpUrl) startInApp();
    else setScreen("choose");
  };

  const connectTo = (a: Assistant) => {
    setAssistant(a);
    setScreen("connect");
  };

  // Après « C'est fait » (ou « Continuer quand même ») : pas de fin sèche, le premier message à envoyer.
  const connectedTo = (a: Assistant) => {
    setAssistant(a);
    setScreen("start");
  };

  const top = (
    <div className={s.wtop}>
      <Wordmark markSize={26} textSize="1.2rem" />
      <Button type="button" variant="ghost" size="sm" className="-mr-3" onClick={skip} disabled={leaving}>{t("skip")}</Button>
    </div>
  );
  const stepLabel = <span className="sr-only">{t("step", { current, total })}</span>;
  const orApp = (key: "orApp" | "orAppShort") => (
    <span className={s.alt}>
      {t.rich(key, { link: (c) => <button type="button" className={`lnk ${s.linkBtn}`} onClick={startInApp} disabled={leaving}>{c}</button> })}
    </span>
  );

  let body: ReactNode;
  if (screen === "welcome") {
    body = (
      <section className={s.screen} aria-labelledby="intro-title">
        {top}
        <div className={s.wbody}>
          <svg className={s.bmark} viewBox="0 0 256 256" aria-hidden="true" focusable="false">
            <path className={s.ring} fill="currentColor" d={RING} />
            <circle className={s.n} cx="162.1" cy="43.6" r="20" fill={MARK_NODE} />
            <circle className={s.d1} fill="currentColor" cx="198.7" cy="70.7" r="14" />
            <circle className={s.d2} fill="currentColor" cx="215" cy="101.4" r="9" />
          </svg>
          <h1 id="intro-title" ref={headingRef} tabIndex={-1} className={s.heading}>
            {name ? <>{t("hello", { name })}<span className={s.l2}>{t("welcome")}</span></> : t("welcome")}
            {stepLabel}
          </h1>
          <p className={s.lead}>{t("lead")}</p>
          <OffersConsent className={s.consent} checked={offers} onChange={changeOffers} />
          <Button type="button" variant="primary" size="lg" className={s.start} onClick={next} disabled={leaving}>
            {t("start")}
            <ArrowRight className="size-4" strokeWidth={2} aria-hidden="true" />
          </Button>
          <div className={s.esc}>{t.rich("escHint", { kbd: (c) => <kbd>{c}</kbd> })}</div>
        </div>
      </section>
    );
  } else if (screen === "choose") {
    body = (
      <DemoScreen
        top={top}
        heading={<h2 id="intro-title" ref={headingRef} tabIndex={-1} className={`${s.heading} ${s.lbl}`}>{t("demoLabel")}{stepLabel}</h2>}
        onPick={connectTo}
        orApp={orApp("orApp")}
        leaving={leaving}
      />
    );
  } else if (screen === "connect") {
    body = (
      <section className={`${s.screen} ${s.e2}`} aria-labelledby="intro-title">
        {top}
        <h2 id="intro-title" ref={headingRef} tabIndex={-1} className={`${s.heading} ${s.title}`}>{t("connectTitle")}{stepLabel}</h2>
        <p className={s.sub}>{t("connectSub")}</p>
        <ConnectCard
          initial={assistant}
          url={mcpUrl ?? ""}
          links={links}
          leaving={leaving}
          onConnected={connectedTo}
          orApp={orApp("orAppShort")}
        />
      </section>
    );
  } else {
    body = (
      <section className={`${s.screen} ${s.e2}`} aria-labelledby="intro-title">
        {top}
        <h2 id="intro-title" ref={headingRef} tabIndex={-1} className={`${s.heading} ${s.title}`}>
          {t("firstTitle", { assistant: ASSISTANT_LABEL[assistant] })}{stepLabel}
        </h2>
        <p className={s.sub}>{t("firstSub")}</p>
        <FirstMessage assistant={assistant} leaving={leaving} onEnter={() => void leave("completed", "mcp", "/")} />
      </section>
    );
  }

  return (
    <main className={s.root}>
      {body}
    </main>
  );
}

type DemoPhase = "typing" | "reading" | "ready" | "done";

/**
 * Montre au lieu d'expliquer : une vraie question de révision se tape, Cortex relit les fichiers du
 * cours, puis la boucle s'affiche ligne à ligne (faiblesses → prochaine série → examen blanc en
 * dernier), puis les deux boutons. Vue une fois par compte : un clic ou une touche (sauf Échap, qui
 * passe l'intro) la termine d'un coup ; moins de mouvement = état final d'emblée. Les
 * boutons restent inertes (ni focus ni lecteur d'écran) tant qu'ils ne sont pas visibles ;
 * le lecteur d'écran lit la démo d'une traite (texte masqué) au lieu de lettre par lettre.
 */
function DemoScreen({ top, heading, onPick, orApp, leaving }: {
  top: ReactNode;
  heading: ReactNode;
  onPick: (a: Assistant) => void;
  orApp: ReactNode;
  leaving: boolean;
}) {
  const t = useTranslations("intro");
  const prompt = t("demoPrompt");
  const [typed, setTyped] = useState(0);
  const [phase, setPhase] = useState<DemoPhase>("typing");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusFirst = useRef(false);
  const ctas = useRef<HTMLDivElement>(null);

  const finish = useCallback((withFocus: boolean) => {
    if (timer.current) clearTimeout(timer.current);
    focusFirst.current = withFocus;
    setTyped(prompt.length);
    setPhase("done");
  }, [prompt.length]);

  useEffect(() => {
    const later = (fn: () => void, ms: number) => { timer.current = setTimeout(fn, ms); };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      later(() => finish(false), 0);
      return () => { if (timer.current) clearTimeout(timer.current); };
    }
    let i = 0;
    const type = () => {
      i += 1;
      setTyped(i);
      if (i < prompt.length) later(type, 32 + Math.random() * 40);
      else later(() => {
        setPhase("reading");
        later(() => {
          setPhase("ready");
          later(() => setPhase("done"), 1300); // le temps que les trois lignes arrivent
        }, 1600);
      }, 350);
    };
    later(type, 500);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [prompt.length, finish]);

  // Une touche termine la démo et met le focus sur le premier bouton (Tab ne saute pas les boutons).
  useEffect(() => {
    if (phase === "done") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (["Shift", "Meta", "Control", "Alt"].includes(e.key)) return;
      e.preventDefault();
      finish(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [phase, finish]);

  useEffect(() => {
    if (phase === "done" && focusFirst.current) ctas.current?.querySelector("button")?.focus();
  }, [phase]);

  const done = phase === "done";
  const answered = phase === "ready" || done;
  return (
    <section
      className={`${s.screen} ${s.e2} ${s.demo}`}
      aria-labelledby="intro-title"
      onPointerDown={done ? undefined : () => finish(false)}
    >
      {top}
      <div className={s.stage} data-done={done ? "" : undefined}>
        {heading}
        <p className="sr-only">{t("demoSr", { prompt })}</p>
        <p className={s.prompt} aria-hidden="true">
          {prompt.slice(0, typed)}
          {!answered && <span className={s.cur} />}
          {typed < prompt.length && <span className={s.rest}>{prompt.slice(typed)}</span>}
        </p>
        {/* Ce que l'app montre pendant une génération : la marque qui tourne, l'étape, la barre bleue. */}
        <div className={`${s.res} ${phase !== "typing" ? s.on : ""}`} aria-hidden="true">
          <div className={s.resLine}>
            <CortexMark size={22} spinning={phase === "reading"} className="shrink-0" />
            {answered ? (
              <ol className={`${s.loop} ${phase === "ready" ? s.play : ""}`} aria-label={t("demoAnswer")}>
                {(["demoWeak", "demoNext", "demoLast"] as const).map((k) => (
                  <li key={k}>{t.rich(k, { b: (c) => <b>{c}</b> })}</li>
                ))}
              </ol>
            ) : (
              <span>{t("demoReading")}</span>
            )}
          </div>
          <ProgressBar value={answered ? 1 : phase === "reading" ? 0.7 : 0} />
        </div>
        <div ref={ctas} className={s.ctas} inert={!done}>
          <Button type="button" variant="primary" size="lg" onClick={() => onPick("claude")} disabled={leaving}>
            {t("connectClaude")}
          </Button>
          <Button type="button" size="lg" onClick={() => onPick("chatgpt")} disabled={leaving}>
            {t("connectChatgpt")}
          </Button>
        </div>
        <div className={s.who} inert={!done}>{orApp}</div>
        {!done && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={s.skipDemo}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onPick("claude")}
            disabled={leaving}
          >
            {t("skipDemo")}
            <ArrowRight className="size-3.5" strokeWidth={2} aria-hidden="true" />
          </Button>
        )}
      </div>
    </section>
  );
}

/** Fiches publiées (27/11/2026) : Claude, annuaire des connecteurs ; ChatGPT, plugin « Cortex Exam ». */
const LISTING: Record<Assistant, string> = { claude: MCP_CLAUDE_DIRECTORY_URL, chatgpt: MCP_CHATGPT_PLUGIN_URL };

/**
 * Écran du connecteur : d'abord la fiche officielle de Cortex (un clic sur « Connecter », puis la connexion
 * Cortex) ; l'ajout à la main par l'adresse reste replié dessous, en secours. « C'est fait » vérifie.
 */
function ConnectCard({ initial, url, links, leaving, onConnected, orApp }: {
  initial: Assistant;
  url: string;
  links: Record<Assistant, string>;
  leaving: boolean;
  onConnected: (a: Assistant) => void;
  orApp: ReactNode;
}) {
  const t = useTranslations("intro");
  const [assistant, setAssistant] = useState<Assistant>(initial);
  const [check, setCheck] = useState<"idle" | "checking" | "missing" | "failed">("idle");
  const tabRefs = useRef<Record<Assistant, HTMLButtonElement | null>>({ claude: null, chatgpt: null });
  const assistants = (Object.keys(ASSISTANT_LABEL) as Assistant[]).map((id) => ({ id, label: ASSISTANT_LABEL[id] }));

  const verify = async () => {
    setCheck("checking");
    try {
      const res = await fetch("/api/account/connected-apps", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const { apps } = (await res.json()) as { apps: unknown[] };
      if (apps.length > 0) onConnected(assistant);
      else setCheck("missing");
    } catch {
      setCheck("failed");
    }
  };

  // Onglets au clavier (motif WAI-ARIA) : flèches gauche/droite, focus suit la sélection.
  const onTabKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const nextId: Assistant = assistant === "claude" ? "chatgpt" : "claude";
    setAssistant(nextId);
    tabRefs.current[nextId]?.focus();
  };

  const link = (c: ReactNode) => <a href={links[assistant]} target="_blank" rel="noopener noreferrer" className="lnk">{c}</a>;

  return (
    <div className={`${s.connect} ${s.rail}`}>
      <div className={s.tabs} role="tablist" aria-label={t("assistantTabs")}>
        {assistants.map((a) => (
          <button
            key={a.id}
            ref={(el) => { tabRefs.current[a.id] = el; }}
            type="button"
            role="tab"
            id={`intro-tab-${a.id}`}
            aria-selected={assistant === a.id}
            aria-controls="intro-steps"
            tabIndex={assistant === a.id ? 0 : -1}
            className={s.tab}
            onClick={() => setAssistant(a.id)}
            onKeyDown={onTabKey}
          >
            {a.label}
          </button>
        ))}
      </div>
      <div id="intro-steps" role="tabpanel" aria-labelledby={`intro-tab-${assistant}`}>
        <ol className={s.steps}>
          <li>
            {t(assistant === "claude" ? "listingClaude" : "listingChatgpt")}
            <Button href={LISTING[assistant]} target="_blank" rel="noopener noreferrer" className={s.listing}>
              {t(assistant === "claude" ? "openClaude" : "openChatgpt")}
              <ArrowUpRight className="size-4" strokeWidth={2} aria-hidden="true" />
            </Button>
          </li>
          <li>{t("step3")}</li>
        </ol>
        <details className={s.manual}>
          <summary>{t("manualToggle")}</summary>
          <p className={s.lede}>
            {t.rich(assistant === "claude" ? "claude1" : "chatgpt1", { link })}{" "}
            {t(assistant === "claude" ? "step2" : "chatgpt2")}
          </p>
          <CopyField id="intro-mcp-url" text={url} label={t("addressLabel")} />
          {assistant === "chatgpt" && <p className={s.note}>{t("chatgpt3")} {t("chatgptNote")}</p>}
        </details>
      </div>
      <div className={s.foot}>
        <Button type="button" variant="primary" size="lg" onClick={() => void verify()} disabled={leaving || check === "checking"}>
          {check === "checking" ? t("checking") : t("done")}
          <ArrowRight className="size-4" strokeWidth={2} aria-hidden="true" />
        </Button>
        {orApp}
      </div>
      <p className={s.status} role="status">
        {check === "missing" ? t("notYet") : check === "failed" ? t("checkFailed") : ""}
      </p>
      {(check === "missing" || check === "failed") && (
        <Button type="button" onClick={() => onConnected(assistant)} disabled={leaving}>{t("continueAnyway")}</Button>
      )}
    </div>
  );
}

/**
 * Après le branchement : le premier message à envoyer dans l'assistant. Il ouvre la conversation où
 * Cortex se présente lui-même (bloc `first_contact`, lib/method/first-contact.ts : installation en Pro,
 * ce que fait le gratuit sinon) ; l'intro ne fait que l'annoncer, sans le répéter.
 */
function FirstMessage({ assistant, leaving, onEnter }: {
  assistant: Assistant;
  leaving: boolean;
  onEnter: () => void;
}) {
  const t = useTranslations("intro");
  return (
    <div className={`${s.connect} ${s.rail}`}>
      {assistant === "chatgpt" && <p className={s.lede}>{t("firstChatgpt")}</p>}
      <CopyField
        id="intro-first-message"
        text={t("firstMessage")}
        label={t("firstMessageLabel")}
        copyName={t("copyMessage")}
        className={s.msg}
      />
      <p className={s.lede}>{t("firstNext")}</p>
      <div className={s.foot}>
        <Button type="button" variant="primary" size="lg" onClick={onEnter} disabled={leaving}>
          {t("enterApp")}
          <ArrowRight className="size-4" strokeWidth={2} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
