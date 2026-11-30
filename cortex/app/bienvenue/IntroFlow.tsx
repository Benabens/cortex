"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { CortexMark, MARK_NODE } from "@/components/shell/CortexMark";
import { Wordmark } from "@/components/shell/Logo";
import type { IntroEcran2, IntroFond } from "@/lib/onboarding/intro-config";
import s from "./intro.module.css";

type Screen = "welcome" | "choose" | "connect";
type Assistant = "claude" | "chatgpt";
type Path = "mcp" | "app";

/** Fragments d'annales du fond A : position et profondeur reprises de la maquette (texte dans messages). */
type FragmentKey = "f1" | "f2" | "f3" | "f4" | "f5" | "f6" | "f7" | "f8" | "f9" | "f10" | "f11" | "f12";
const FRAGMENTS: Array<{ key: FragmentKey; depth: "far" | "mid" | "near"; hideOnPhone?: boolean; math?: boolean; style: CSSProperties }> = [
  { key: "f1", depth: "far", style: { left: "7%", top: "14%", "--dx": "20px" } as CSSProperties },
  { key: "f2", depth: "mid", hideOnPhone: true, math: true, style: { left: "9%", top: "21%" } },
  { key: "f3", depth: "near", style: { left: "5%", top: "27%", "--dy": "18px" } as CSSProperties },
  { key: "f4", depth: "mid", hideOnPhone: true, style: { right: "8%", top: "11%", "--dx": "-22px" } as CSSProperties },
  { key: "f5", depth: "near", hideOnPhone: true, style: { right: "12%", top: "17%", "--dx": "-12px" } as CSSProperties },
  { key: "f6", depth: "far", math: true, style: { right: "4%", top: "30%" } },
  { key: "f7", depth: "mid", style: { left: "3%", bottom: "30%", "--dy": "-16px" } as CSSProperties },
  { key: "f8", depth: "far", hideOnPhone: true, math: true, style: { left: "11%", bottom: "20%" } },
  { key: "f9", depth: "near", style: { left: "6%", bottom: "12%", "--dx": "16px" } as CSSProperties },
  { key: "f10", depth: "mid", hideOnPhone: true, style: { right: "9%", bottom: "34%", "--dx": "-18px" } as CSSProperties },
  { key: "f11", depth: "far", math: true, style: { right: "14%", bottom: "21%" } },
  { key: "f12", depth: "near", style: { right: "5%", bottom: "10%" } },
];

const RING = "M235.9 158A112 112 0 1 1 128 16L128 58A70 70 0 1 0 191.2 158Z";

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

export function IntroFlow({ name, mcpUrl, links, fond, ecran2 }: {
  name: string | null;
  mcpUrl: string | null;
  links: Record<Assistant, string>;
  fond: IntroFond;
  ecran2: IntroEcran2;
}) {
  const t = useTranslations("intro");
  const router = useRouter();
  const [screen, setScreen] = useState<Screen>("welcome");
  const [leaving, setLeaving] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shown = useRef(false);
  const firstScreen = useRef(true);

  // Sans connecteur (MCP coupé sur l'instance), il n'y a pas de choix à proposer : l'app directement.
  const total = !mcpUrl ? 1 : ecran2 === "c" ? 2 : 3;
  const current = screen === "welcome" ? 1 : screen === "choose" ? 2 : 3;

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

  const skip = useCallback(() => void leave("skipped", undefined, "/"), [leave]);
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

  const next = () => {
    if (!mcpUrl) startInApp();
    else setScreen(ecran2 === "c" ? "connect" : "choose");
  };

  const top = (
    <div className={s.wtop}>
      <Wordmark markSize={24} textSize="20px" />
      <button type="button" className={s.ghost} onClick={skip} disabled={leaving}>{t("skip")}</button>
    </div>
  );
  const fragment = (key: FragmentKey) =>
    t.rich(`fragments.${key}`, { sub: (c) => <sub>{c}</sub>, sup: (c) => <sup>{c}</sup>, b: (c) => <b>{c}</b> });
  const stepLabel = <span className={s.srOnly}>{t("step", { current, total })}</span>;
  const orApp = (key: "orApp" | "orAppShort") => (
    <span className={s.alt}>
      {t.rich(key, { link: (c) => <button type="button" className={s.linkBtn} onClick={startInApp} disabled={leaving}>{c}</button> })}
    </span>
  );

  let body: ReactNode;
  if (screen === "welcome") {
    body = (
      <section className={s.screen} aria-labelledby="intro-title">
        <div className={`${s.bg} ${s.fa}`} aria-hidden="true">
          <div className={s.sheet} style={{ left: "4%", top: "9%", "--dx": "18px", "--dy": "-26px" } as CSSProperties} />
          <div className={s.sheet} style={{ right: "6%", bottom: "6%", transform: "rotate(3deg)", "--dx": "-16px", "--dy": "20px" } as CSSProperties} />
          {FRAGMENTS.map((f) => (
            <div key={f.key} className={`${s.frag} ${s[f.depth]} ${f.hideOnPhone ? s.hm : ""}`} style={f.style}>
              {f.math ? <span className={s.m}>{fragment(f.key)}</span> : fragment(f.key)}
            </div>
          ))}
        </div>
        <div className={`${s.bg} ${s.fc}`} aria-hidden="true" />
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
          <p>{t("lead")}</p>
          <button type="button" className={s.btn} onClick={next} disabled={leaving}>
            {t("start")}
            <ArrowRight className="size-4" strokeWidth={2.5} aria-hidden="true" />
          </button>
          <div className={s.esc}>{t.rich("escHint", { kbd: (c) => <kbd>{c}</kbd> })}</div>
        </div>
      </section>
    );
  } else if (screen === "choose" && ecran2 === "a") {
    body = (
      <section className={`${s.screen} ${s.e2}`} aria-labelledby="intro-title">
        {top}
        <h2 id="intro-title" ref={headingRef} tabIndex={-1} className={s.heading}>{t("chooseTitle")}{stepLabel}</h2>
        <p className={s.sub}>{t("chooseSub")}</p>
        <div className={s.row}>
          <div className={`${s.opt} ${s.main}`}>
            <span className={s.pill}>{t("fastest")}</span>
            <h3>{t("mcpTitle")}</h3>
            <p>{t("mcpBody")}</p>
            <ChatExample />
            <button type="button" className={s.btn} onClick={() => setScreen("connect")}>
              {t("mcpCta")}
              <ArrowRight className="size-4" strokeWidth={2.5} aria-hidden="true" />
            </button>
          </div>
          <div className={`${s.opt} ${s.side}`}>
            <div>
              <h3>{t("appTitle")}</h3>
              <p>{t("appBody")}</p>
            </div>
            <button type="button" className={s.btn2} onClick={startInApp} disabled={leaving}>{t("appCta")}</button>
          </div>
        </div>
      </section>
    );
  } else if (screen === "choose" && ecran2 === "b") {
    body = (
      <section className={`${s.screen} ${s.e2}`} aria-labelledby="intro-title">
        {top}
        <h2 id="intro-title" ref={headingRef} tabIndex={-1} className={s.heading}>{t("assistantTitle")}{stepLabel}</h2>
        <p className={s.sub}>{t("mcpBody")}</p>
        <div className={`${s.opt} ${s.main} ${s.single}`}>
          <ChatExample />
          <button type="button" className={s.btn} onClick={() => setScreen("connect")}>
            {t("mcpCta")}
            <ArrowRight className="size-4" strokeWidth={2.5} aria-hidden="true" />
          </button>
        </div>
        <div className={s.alt}>{orApp("orApp")}</div>
      </section>
    );
  } else {
    body = (
      <section className={`${s.screen} ${s.e2}`} aria-labelledby="intro-title">
        {top}
        <h2 id="intro-title" ref={headingRef} tabIndex={-1} className={s.heading}>{t("connectTitle")}{stepLabel}</h2>
        <p className={s.sub}>{t("connectSub")}</p>
        <ConnectCard
          url={mcpUrl ?? ""}
          links={links}
          leaving={leaving}
          onConnected={() => void leave("completed", "mcp", "/")}
          orApp={orApp("orAppShort")}
        />
      </section>
    );
  }

  return (
    <main className={s.root} data-fond={fond}>
      {body}
    </main>
  );
}

/** Montre au lieu d'expliquer : une demande, l'appel à Cortex, la réponse. */
function ChatExample() {
  const t = useTranslations("intro");
  return (
    <figure className={s.chat} aria-label={t("chatLabel")} style={{ marginInline: 0 }}>
      <div className={s.me}>{t("chatMe")}</div>
      <div className={s.tool}>
        <CortexMark size={14} />
        {t("chatTool")}
      </div>
      <div className={s.ai}>{t("chatAi")}</div>
    </figure>
  );
}

/** Écran du connecteur : l'adresse à copier, trois étapes par assistant, et « C'est fait » qui vérifie. */
function ConnectCard({ url, links, leaving, onConnected, orApp }: {
  url: string;
  links: Record<Assistant, string>;
  leaving: boolean;
  onConnected: () => void;
  orApp: ReactNode;
}) {
  const t = useTranslations("intro");
  const [assistant, setAssistant] = useState<Assistant>("claude");
  const [copyState, setCopyState] = useState<"idle" | "done" | "manual">("idle");
  const [check, setCheck] = useState<"idle" | "checking" | "missing" | "failed">("idle");
  const tabRefs = useRef<Record<Assistant, HTMLButtonElement | null>>({ claude: null, chatgpt: null });
  const assistants: Array<{ id: Assistant; label: string }> = [
    // i18n-allow: noms de marque
    { id: "claude", label: "Claude" },
    // i18n-allow: noms de marque
    { id: "chatgpt", label: "ChatGPT" },
  ];

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopyState("done");
    } catch {
      const el = document.getElementById("intro-mcp-url");
      if (el) {
        const range = document.createRange();
        range.selectNodeContents(el);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      }
      setCopyState("manual");
    }
  };

  const verify = async () => {
    setCheck("checking");
    try {
      const res = await fetch("/api/account/connected-apps", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const { apps } = (await res.json()) as { apps: unknown[] };
      if (apps.length > 0) onConnected();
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

  const link = (c: ReactNode) => <a href={links[assistant]} target="_blank" rel="noopener noreferrer">{c}</a>;

  return (
    <div className={`${s.opt} ${s.main} ${s.connect}`}>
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
          <li>{t.rich(assistant === "claude" ? "claude1" : "chatgpt1", { link })}</li>
          <li>{t(assistant === "claude" ? "step2" : "chatgpt2")}</li>
        </ol>
        <div className={s.url}>
          <span id="intro-mcp-url" aria-label={t("addressLabel")}>{url}</span>
          <button type="button" className={s.copy} onClick={() => void copy()}>
            {copyState === "done" ? t("copied") : t("copy")}
          </button>
          <span className={s.srOnly} aria-live="polite">{copyState === "done" ? t("copied") : copyState === "manual" ? t("copyManual") : ""}</span>
        </div>
        <ol className={s.steps} start={3}>
          <li>{t("step3")}</li>
        </ol>
        {assistant === "chatgpt" && <p className={s.note}>{t("chatgptNote")}</p>}
      </div>
      <div className={s.foot}>
        <button type="button" className={s.btn} onClick={() => void verify()} disabled={leaving || check === "checking"}>
          {check === "checking" ? t("checking") : t("done")}
          <ArrowRight className="size-4" strokeWidth={2.5} aria-hidden="true" />
        </button>
        {orApp}
      </div>
      <p className={s.status} role="status">
        {check === "missing" ? t("notYet") : check === "failed" ? t("checkFailed") : ""}
      </p>
      {(check === "missing" || check === "failed") && (
        <button type="button" className={s.btn2} onClick={onConnected} disabled={leaving}>{t("continueAnyway")}</button>
      )}
    </div>
  );
}
