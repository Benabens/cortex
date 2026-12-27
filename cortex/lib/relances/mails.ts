import { emailButton, emailEsc, emailShell, EMAIL_PALETTE } from "@/lib/email-frame";
import { RULES } from "./rules";
import { DAY, localDay, zoneOrParis } from "./time";
import type { Category, Exam, RuleId } from "./types";

/**
 * RELANCES, les textes des 9 mails, FR et EN, portés du prototype validé par Ben (objet `TXT`).
 * Chaque texte a sa version : changer un mot = incrémenter `v` ; la version part avec l'envoi
 * (ligne relance_sends) pour qu'on sache après coup quel texte l'étudiant a reçu. Module pur.
 *
 * Gabarit : `{{variable}}` ; `{{#weak}}…{{/weak}}` n'apparaît que si des points faibles sont connus,
 * `{{^weak}}…{{/weak}}` seulement sinon ; `[[Libellé]]` = un bouton, dans l'ordre de `paths`.
 * Règle de Ben : aucun prix ni lien vers les tarifs dans un conseil ou un rappel (test).
 */

type Locale = "fr" | "en";
type Text = { v: number; subject: string; body: string };
type MailDef = { fr: Text; en: Text; paths: (c: MailInput) => string[] };

/** Ce qu'il faut pour écrire un mail. `link` fabrique l'URL signée de redirection d'un chemin interne. */
export type MailInput = {
  rule: RuleId;
  locale: Locale;
  firstName: string | null;
  now: number;
  timezone: string | null;
  /** Cours cité (code affiché) et sa clé ; à défaut, le premier examen de `exams`. */
  course?: string | null;
  courseId?: string | null;
  exams?: Exam[];
  /** Points faibles connus, du plus faible au moins faible (facultatif). */
  weak?: string[];
  link: (path: string) => string;
  /** Lien de désinscription signé (null pour un mail de service). */
  unsubscribeUrl: string | null;
};

export type RenderedMail = { subject: string; text: string; html: string; version: string };

const practice = (c: MailInput) => {
  const id = c.courseId ?? c.exams?.[0]?.courseId;
  return [id ? `/entrainement?course=${encodeURIComponent(id)}` : "/entrainement"];
};

const MAILS: Record<RuleId, MailDef> = {
  premier_cours: {
    en: { v: 1, subject: "Your first course takes 2 minutes", body: "Hi {{first_name}},\n\nBen here. I built Cortex for my own exams at EPFL.\n\nIt gets useful once it has one course to work with. The fastest way: create the course and drop in last year's exam. That's enough for Cortex to learn how your professor writes exams.\n\n[[Add your first course]]\n\nIf something got in the way, just reply. I read every answer.\n\nBen" },
    fr: { v: 1, subject: "Ton premier cours prend 2 minutes", body: "Salut {{first_name}},\n\nC'est Ben. J'ai fait Cortex pour mes propres examens à l'EPFL.\n\nIl devient utile dès qu'il a un cours sur lequel travailler. Le plus rapide : crée le cours et dépose l'examen de l'an dernier. Ça suffit à Cortex pour voir comment ton prof écrit ses examens.\n\n[[Ajouter mon premier cours]]\n\nSi quelque chose t'a bloqué, réponds à ce mail. Je lis tout.\n\nBen" },
    paths: () => ["/cours/nouveau"],
  },
  brancher_assistant: {
    en: { v: 1, subject: "Cortex works best inside Claude or ChatGPT", body: "Hi {{first_name}},\n\nI mostly use Cortex without opening the website. I ask Claude \"what should I revise today for {{course}}?\" and it answers with my course, my past exams and my weak points.\n\nIt works the same in ChatGPT. Connecting takes 2 minutes:\n\n[[Connect Cortex to my assistant]]\n\nBen" },
    fr: { v: 1, subject: "Cortex marche mieux dans Claude ou ChatGPT", body: "Salut {{first_name}},\n\nLa plupart du temps, j'utilise Cortex sans ouvrir le site. Je demande à Claude « qu'est-ce que je révise aujourd'hui pour {{course}} ? » et il répond avec mon cours, mes annales et mes points faibles.\n\nÇa marche pareil dans ChatGPT. Le branchement prend 2 minutes :\n\n[[Brancher Cortex à mon assistant]]\n\nBen" },
    paths: () => ["/compte/assistants"],
  },
  apres_premier_examen: {
    en: { v: 1, subject: "Do your mock exam like the real one", body: "Hi {{first_name}},\n\nYour mock exam for {{course}} is ready.\n\nOne tip: do it like the real thing. Timer on, notes away, no peeking at the solutions. Then correct it in Cortex: every mistake becomes a weak point, and the next exercises go straight at it.\n\n[[Open my mock exam]]\n\nBen" },
    fr: { v: 1, subject: "Fais ton examen blanc comme le vrai", body: "Salut {{first_name}},\n\nTon examen blanc de {{course}} est prêt.\n\nUn conseil : fais-le comme le vrai. Chrono lancé, notes rangées, sans regarder le corrigé. Corrige-le ensuite dans Cortex : chaque erreur devient un point faible, et les exercices suivants tapent dedans.\n\n[[Ouvrir mon examen blanc]]\n\nBen" },
    paths: () => ["/examens"],
  },
  examen_proche: {
    en: { v: 1, subject: "{{course}} in {{days_text}}", body: "Hi {{first_name}},\n\nWhat's coming up:\n\n{{exams}}\n\n{{#weak}}Cortex still sees these weak points in {{course}}:\n\n{{weak}}\n\n{{/weak}}[[{{#weak}}Practice the first one{{/weak}}{{^weak}}Practice now{{/weak}}]]\n\nBen" },
    fr: { v: 1, subject: "{{course}} dans {{days_text}}", body: "Salut {{first_name}},\n\nCe qui arrive :\n\n{{exams}}\n\n{{#weak}}Cortex voit encore ces points faibles en {{course}} :\n\n{{weak}}\n\n{{/weak}}[[{{#weak}}M'entraîner sur le premier{{/weak}}{{^weak}}M'entraîner maintenant{{/weak}}]]\n\nBen" },
    paths: practice,
  },
  sept_jours: {
    en: { v: 1, subject: "One exercise, 10 minutes", body: "Hi {{first_name}},\n\nYou haven't been on Cortex this week, and that's fine. If you have 10 minutes, here's one exercise{{#weak}} on your weakest point in {{course}}: {{weak_1}}{{/weak}}{{^weak}} in {{course}}{{/weak}}.\n\n[[Do the exercise]]\n\nBen" },
    fr: { v: 1, subject: "Un exercice, 10 minutes", body: "Salut {{first_name}},\n\nTu n'es pas passé sur Cortex cette semaine, et c'est très bien comme ça. Si tu as 10 minutes, voici un exercice{{#weak}} sur ton point le plus faible en {{course}} : {{weak_1}}{{/weak}}{{^weak}} en {{course}}{{/weak}}.\n\n[[Faire l'exercice]]\n\nBen" },
    paths: practice,
  },
  apres_examens: {
    en: { v: 1, subject: "How did {{course}} go?", body: "Hi {{first_name}},\n\nExams are done. How did {{course}} go?\n\nOne line is enough, just hit reply. And tell me: did the mock exams look like the real one? I use every answer to improve Cortex.\n\n[[Add my next course]]\n\nBen" },
    fr: { v: 1, subject: "Alors, {{course}} ?", body: "Salut {{first_name}},\n\nC'est fini pour cette session. Comment s'est passé {{course}} ?\n\nUne ligne suffit, réponds directement. Et dis-moi : les examens blancs ressemblaient au vrai ? Chaque réponse sert à améliorer Cortex.\n\n[[Ajouter mon prochain cours]]\n\nBen" },
    paths: () => ["/cours/nouveau"],
  },
  paiement_interrompu: {
    en: { v: 1, subject: "Did something go wrong with the payment?", body: "Hi {{first_name}},\n\nYou started a payment on Cortex and it didn't go through.\n\nIf your card failed, or if something about the offer wasn't clear, reply and tell me. I'll sort it out.\n\n[[Pick up where I left off]]\n\nBen" },
    fr: { v: 1, subject: "Un souci avec le paiement ?", body: "Salut {{first_name}},\n\nTu as commencé un paiement sur Cortex et il n'est pas allé au bout.\n\nSi ta carte n'est pas passée, ou si quelque chose n'était pas clair, réponds-moi. Je m'en occupe.\n\n[[Reprendre où j'en étais]]\n\nBen" },
    paths: () => ["/compte#credits"],
  },
  credits_bas: {
    en: { v: 1, subject: "You're almost out of credits", body: "Hi {{first_name}},\n\nYou don't have enough credits left for another mock exam.\n\nIf you have an exam coming up, here's what you can add:\n\n[[See the options]]\n\nBen" },
    fr: { v: 1, subject: "Tu n'as presque plus de crédits", body: "Salut {{first_name}},\n\nIl ne te reste pas assez de crédits pour un autre examen blanc.\n\nSi tu as un examen bientôt, voici ce que tu peux ajouter :\n\n[[Voir les options]]\n\nBen" },
    paths: () => ["/compte#credits"],
  },
  pro_resilie: {
    en: { v: 1, subject: "Your Pro plan is ending", body: "Hi {{first_name}},\n\nYour Pro plan won't renew. Your courses and your history stay in Cortex.\n\nCould you tell me why, in one click?\n\n[[My exams are over]]\n[[Too expensive]]\n[[Not useful enough]]\n[[Something else]]\n\nBen" },
    fr: { v: 1, subject: "Ton Pro s'arrête", body: "Salut {{first_name}},\n\nTon abonnement Pro ne sera pas renouvelé. Tes cours et ton historique restent dans Cortex.\n\nTu peux me dire pourquoi, en un clic ?\n\n[[Mes examens sont finis]]\n[[Trop cher]]\n[[Pas assez utile]]\n[[Autre chose]]\n\nBen" },
    // La réponse est dans le chemin : le clic gardé dit pourquoi (lot C l'affiche).
    paths: () => ["examens_finis", "trop_cher", "pas_assez_utile", "autre"].map((r) => `/compte?pourquoi=${r}`),
  },
};

const FOOTER: Record<Locale, { why: string; service: string; stop: Record<Exclude<Category, "service">, string> }> = {
  fr: {
    why: "Tu reçois ce mail parce que tu as un compte Cortex.",
    service: "Tu reçois ce mail parce que ton abonnement Pro va s'arrêter.",
    stop: { conseil: "Ne plus recevoir de conseils", rappel: "Ne plus recevoir de rappels d'examen", offre: "Ne plus recevoir d'offres" },
  },
  en: {
    why: "You get this email because you have a Cortex account.",
    service: "You get this email because your Pro plan is ending.",
    stop: { conseil: "No more tips", rappel: "No more exam reminders", offre: "No more offers" },
  },
};

/** Version du texte d'un mail, gardée dans la ligne d'envoi : « règle/langue/vN ». */
export function mailVersion(rule: RuleId, locale: Locale): string {
  return `${rule}/${locale}/v${MAILS[rule][locale].v}`;
}

function examDate(at: number, locale: Locale, tz: string): string {
  return new Intl.DateTimeFormat(locale === "fr" ? "fr-FR" : "en-GB", { day: "numeric", month: "long", timeZone: tz }).format(at);
}

export function renderMail(c: MailInput): RenderedMail {
  const def = MAILS[c.rule];
  const t = def[c.locale];
  const fr = c.locale === "fr";
  const tz = zoneOrParis(c.timezone);
  const exams = [...(c.exams ?? [])].sort((a, b) => a.at - b.at);
  const course = c.course ?? exams[0]?.course ?? (fr ? "ton cours" : "your course");
  const days = exams[0] ? Math.max(0, localDay(exams[0].at, tz) - localDay(c.now, tz)) : 0;
  const weak = (c.weak ?? []).filter((w) => w.trim());
  const vars: Record<string, string> = {
    course,
    days_text: fr ? `${days} jour${days > 1 ? "s" : ""}` : `${days} day${days === 1 ? "" : "s"}`,
    exams: exams.map((x) => `·  ${x.course}, ${examDate(x.at, c.locale, tz)}`).join("\n") || `·  ${course}`,
    weak: weak.map((w) => `·  ${w}`).join("\n"),
    weak_1: weak[0] ?? "",
  };
  const fill = (s: string) => s
    .replace(/\{\{#weak\}\}([\s\S]*?)\{\{\/weak\}\}/g, (_, inner: string) => (weak.length ? inner : ""))
    .replace(/\{\{\^weak\}\}([\s\S]*?)\{\{\/weak\}\}/g, (_, inner: string) => (weak.length ? "" : inner))
    .replace(/ ?\{\{first_name\}\}/g, c.firstName?.trim() ? ` ${c.firstName.trim()}` : "")
    .replace(/\{\{(\w+)\}\}/g, (m, k: string) => vars[k] ?? m);

  const subject = fill(t.subject);
  const paths = def.paths(c);
  let n = 0;
  const blocks = fill(t.body).split("\n\n").map((block) => block.split("\n").map((line) => {
    const b = /^\[\[(.+)\]\]$/.exec(line);
    return b ? { label: b[1], href: c.link(paths[Math.min(n++, paths.length - 1)]) } : line;
  }));

  const category = RULES[c.rule].category;
  const foot = FOOTER[c.locale];
  const stop = category !== "service" && c.unsubscribeUrl ? { label: foot.stop[category], href: c.unsubscribeUrl } : null;
  const why = category === "service" ? foot.service : foot.why;

  const text = [
    ...blocks.map((lines) => lines.map((l) => (typeof l === "string" ? l : `${l.label}${fr ? " : " : ": "}${l.href}`)).join("\n")),
    "--",
    why + (stop ? `\n${stop.label}${fr ? " : " : ": "}${stop.href}` : ""),
  ].join("\n\n");

  const P = EMAIL_PALETTE;
  const card = blocks.map((lines) => {
    if (lines.every((l) => typeof l !== "string")) {
      return lines.map((l) => (typeof l === "string" ? "" : emailButton(l.href, l.label, "8px 0 0"))).join("");
    }
    return `<p style="margin:0 0 14px">${lines.map((l) => (typeof l === "string" ? emailEsc(l) : `<a href="${emailEsc(l.href)}" style="color:${P.link}">${emailEsc(l.label)}</a>`)).join("<br>")}</p>`;
  }).join("");
  const footer = emailEsc(why) + (stop ? `<br><a href="${emailEsc(stop.href)}" style="color:${P.link}">${emailEsc(stop.label)}</a>` : "");
  const html = emailShell({ lang: c.locale, title: subject, card, footer });

  return { subject, text, html, version: mailVersion(c.rule, c.locale) };
}
