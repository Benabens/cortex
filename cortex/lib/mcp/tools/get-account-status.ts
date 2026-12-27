import * as z from "zod/v4";
import { billingEnabled, creditCost, fromCenti, purchasedBalanceCenti, subscriptionCreditsCenti } from "@/lib/billing/credits";
import { accountPasses, passBalanceCenti } from "@/lib/billing/exam-pass";
import { dailyLimit, usedToday } from "@/lib/billing/guards";
import { getUsageLimits } from "@/lib/billing/limits";
import { remainingLine } from "@/lib/billing/limits-text";
import { getUsageAccount, getUsageHistory, type UsageEntry } from "@/lib/billing/usage-history";
import { translator } from "@/lib/i18n/translate";
import { isOwner } from "@/lib/billing/owner";
import { dailyIngestLimit, usedIngestsToday } from "@/lib/billing/reserve";
import { costForJob } from "@/lib/jobs";
import { assistantSafeMessage, defineTool, READ_ONLY_HINTS } from "../tool";

const quota = z.object({ used: z.number(), limit: z.number().nullable().describe("null = no daily limit on this instance.") });

const generationLeft = z.object({
  remaining: z.number().nullable().describe("How many more of this kind can be launched, under the most constraining limit; null = no limit."),
  limited_by: z.string().nullable().describe("Which limit sets that number (credits, daily_generations, daily_assistance, daily_compute, monthly_capacity, free_budget, free_capacity, storage)."),
  resets_at: z.string().nullable().describe("When that limit resets (ISO 8601, UTC); null for credits (they come back by buying or with the subscription)."),
  can_launch_now: z.boolean(),
  blocked_reason: z.string().nullable().describe("When can_launch_now is false: the exact message the app and the generation tools return. Tell it to the student as is."),
  cost_credits: z.number(),
  summary: z.string().nullable().describe("One line for the student, e.g. \"You have 3 MCQ exams left today · resets tomorrow at 01:00\"."),
});

// Même fonction que la page « Mon usage » de l'app et que les refus des outils payants
// (lib/billing/limits) : un chiffre affiché ici est celui qu'une génération rencontrera.
const usageLimits = z.object({
  generations: z.object({
    mock_exam: generationLeft.describe("Written mock exam, standard size."),
    mcq_exam: generationLeft.describe("Multiple-choice mock exam, 20 questions + 3 open ones."),
    exercise: generationLeft,
    prepare_course: generationLeft,
    check_answer: generationLeft,
    drill: generationLeft,
  }).loose(),
  limits: z.array(z.object({
    key: z.string(),
    label: z.string(),
    used: z.number().nullable(),
    limit: z.number().nullable(),
    remaining: z.number().nullable(),
    unit: z.string().describe("credits, generations, %, MB… Spending caps are given as a percentage, never as an amount of money."),
    resets_at: z.string().nullable(),
  })),
}).loose();

// Soldes séparés, mois en cours et derniers mouvements (lib/billing/usage-history, comme la page
// Usage de l'app). Ajouté à la RACINE, ouverte : un client au schéma d'avant l'accepte (#52).
const accountUsage = z.object({
  unlimited: z.boolean().describe("true = owner of this instance: nothing is charged, there is no balance or monthly gauge."),
  pro_credits_left: z.number().nullable().describe("Pro subscription credits left in the current window; null when unlimited or billing is off."),
  pack_credits_left: z.number().nullable().describe("Credits from purchased packs; they never expire. null when unlimited or billing is off."),
  pro_used_this_month: z.number().nullable().describe("Pro credits used in the current window; null without an active Pro subscription."),
  pro_monthly_allowance: z.number().nullable().describe("Pro credits granted per window; null without an active Pro subscription."),
  pro_resets_at: z.string().nullable().describe("When Pro credits are reset to the allowance (ISO 8601, UTC). null without Pro: pack credits never reset."),
  pro_ends: z.boolean().describe("true when the subscription stops at pro_resets_at instead of renewing (cancellation scheduled)."),
  pack_credits_used_this_month: z.number().nullable().describe("Pack credits spent since month_since, refunds deducted."),
  month_since: z.string().nullable().describe("Start of the counted period (current Pro window, otherwise the first day of the month), ISO 8601 UTC."),
  recent: z.array(z.string()).describe("Most recent credit movements, newest first, one compact line each: date · action · course · credits (Pro/packs split) · refund · origin."),
});

const output = z.object({
  billing_enabled: z.boolean(),
  owner_mode: z.boolean().describe("true = owner of this Cortex instance: nothing is charged or counted, credits and daily limits do not apply."),
  credits: z.object({
    balance: z.number().describe("Total credits available now (purchased + this month's subscription credits + exam pass credits in their window)."),
    purchased: z.number(),
    subscription_this_month: z.number(),
  }).nullable(),
  costs: z.object({
    mock_exam: z.number().describe("Credits for a standard mock exam (up to 8 exercises; a longer one costs more)."),
    drill: z.number(),
    check_answer: z.number(),
  }),
  // `costs` reste tel quel : publié en objet fermé (additionalProperties: false), un champ de plus
  // y casserait un client qui a gardé le schéma en cache (#52). Seule la racine tolère un ajout :
  // le détail par type vit donc ici, lui-même ouvert aux types à venir.
  costs_by_type: z.object({
    mock_exam: z.number().describe("Written-exercise mock exam, standard size."),
    mcq_exam: z.number().describe("Multiple-choice (QCM) mock exam, standard size: 20 questions + 3 open ones; a longer one costs more."),
    exercise: z.number().describe("A single generated exercise."),
    prepare_course: z.number().describe("Preparing a course (ingestion, exam format, plan)."),
    exam_format: z.number().describe("Re-detecting the exam format after adding past exams."),
    drill: z.number(),
    check_answer: z.number(),
  }).loose().describe("Credits per kind of generation, as charged on this instance (owner: nothing is charged)."),
  quotas: z.object({ generations: quota, assistance: quota, imports: quota.describe("New course sources added per day (add_course_source, request_upload); higher on the Pro plan (D9).") }),
  // Ajouté à la RACINE (ouverte), comme costs_by_type : un client au schéma d'avant l'accepte (#52).
  exam_pass: z.object({
    credits_left: z.number().describe("Exam pass credits usable right now (spent before any other credits)."),
    passes: z.array(z.object({
      credits_left: z.number(),
      starts_at: z.string().describe("First moment they can be used, in ISO 8601 UTC."),
      last_day: z.string().describe("Last day the credits can be used (YYYY-MM-DD, Europe/Zurich); what is left after it is lost."),
      exam_date: z.string().nullable(),
      status: z.enum(["upcoming", "active"]),
    })).describe("Passes not yet finished, soonest end first."),
  }).nullable().describe("Exam pass: dated credits usable in the weeks before an exam. null when billing is off or the account never bought one."),
  account_usage: accountUsage.describe("Balance split between Pro and pack credits, this month's consumption, when Pro credits reset, and the latest movements: the same as the Usage page of the app."),
  usage_limits: usageLimits.describe("Every limit that can stop a generation, and how many of each kind can still be launched. Check it before suggesting a paid action."),
  app_link: z.string(),
});

/** « 2026-12-15 · Written exam · ML · -30 (Pro 12, packs 18) · refunded +10 (partial) · via Claude » — anglais, comme le reste du connecteur. */
export function movementLine(e: UsageEntry): string {
  const t = translator("en");
  const n = (x: number) => String(Math.round(x * 100) / 100);
  const parts = [e.at.slice(0, 10), t(`account.usage.history.action.${e.action}`)];
  if (e.course) parts.push(e.course.short);
  let amount = `${e.credits > 0 ? "+" : ""}${n(e.credits)}`;
  if (e.fromPro > 0) amount += e.fromPacks > 0 ? ` (Pro ${n(e.fromPro)}, packs ${n(e.fromPacks)})` : " (Pro)";
  parts.push(amount);
  if (e.refund) parts.push(`refunded +${n(e.refund.credits)}${e.refund.partial ? " (partial)" : ""}`);
  if (e.origin) parts.push(e.origin.channel === "web" ? "via the app" : `via ${e.origin.client ?? "an AI assistant"}`);
  return parts.join(" · ");
}

export default defineTool({
  name: "get_account_status",
  title: "Get my credits and limits",
  description:
    "Returns the student's credit balance, the cost of each kind of generation (written or multiple-choice mock exam, exercise, course preparation, " +
    "format detection, drill, answer check), and today's usage against the daily limits " +
    "(mock exams count as generations; drills and answer checks count as assistance). " +
    "usage_limits gives every limit that can stop a generation (credits, daily quotas, daily compute, monthly capacity, storage) with its reset time, " +
    "and how many of each kind the student can still launch: the same numbers the app shows and the paid tools enforce. " +
    "account_usage splits the balance between Pro and pack credits, gives this month's consumption, when Pro credits reset, and the latest credit movements. " +
    "exam_pass gives the dated exam pass credits and the last day they can be used. Read-only and free.",
  kind: "read",
  annotations: READ_ONLY_HINTS,
  userSummary: "getAccountStatus",
  input: z.object({}),
  output,
  async run(_args, ctx) {
    const on = billingEnabled();
    const owner = await isOwner(ctx.principal.userId);
    const purchased = on ? await purchasedBalanceCenti() : 0;
    const sub = on ? await subscriptionCreditsCenti() : 0;
    const passCenti = on ? await passBalanceCenti(ctx.principal.userId) : 0;
    const passes = on ? await accountPasses(ctx.principal.userId) : [];
    const usage = await getUsageLimits(ctx.principal.userId);
    const left = (k: keyof typeof usage.generations) => {
      const g = usage.generations[k];
      return {
        remaining: g.remaining, limited_by: g.limitedBy, resets_at: g.resetAt, can_launch_now: g.allowed,
        blocked_reason: g.reason === null ? null : assistantSafeMessage(g.reason), cost_credits: g.costCredits, summary: remainingLine(g, usage.now),
      };
    };
    const account = await getUsageAccount(ctx.principal.userId);
    const recent = account.billing && !account.owner ? (await getUsageHistory(ctx.principal.userId, { limit: 10 })).entries : [];
    return {
      billing_enabled: on,
      owner_mode: owner,
      credits: on ? { balance: fromCenti(purchased + sub + passCenti), purchased: fromCenti(purchased), subscription_this_month: fromCenti(sub) } : null,
      exam_pass: passes.length > 0
        ? {
            credits_left: fromCenti(passCenti),
            passes: passes.filter((p) => p.status !== "expired").sort((a, b) => a.endsAt.localeCompare(b.endsAt)).map((p) => ({
              credits_left: p.remaining, starts_at: `${p.startsAt.replace(" ", "T")}Z`, last_day: p.lastDay, exam_date: p.examDate, status: p.status as "upcoming" | "active",
            })),
          }
        : null,
      costs: { mock_exam: fromCenti(creditCost("exam")), drill: fromCenti(creditCost("assist")), check_answer: fromCenti(creditCost("assist")) },
      // Lus comme au débit (creditCost, donc CREDITS_COST_JSON ; costForJob pour la taille standard du QCM).
      costs_by_type: {
        mock_exam: fromCenti(costForJob("exam")),
        mcq_exam: fromCenti(costForJob("qcm")),
        exercise: fromCenti(costForJob("exercise")),
        prepare_course: fromCenti(costForJob("prepare")),
        exam_format: fromCenti(costForJob("format")),
        drill: fromCenti(creditCost("assist")),
        check_answer: fromCenti(creditCost("assist")),
      },
      quotas: {
        generations: { used: await usedToday("gen"), limit: await dailyLimit("gen") },
        assistance: { used: await usedToday("assist"), limit: await dailyLimit("assist") },
        imports: { used: await usedIngestsToday(ctx.principal.userId), limit: await dailyIngestLimit(ctx.principal.userId) },
      },
      usage_limits: {
        generations: {
          mock_exam: left("exam"), mcq_exam: left("qcm"), exercise: left("exercise"),
          prepare_course: left("prepare"), check_answer: left("check"), drill: left("drill"),
        },
        limits: usage.limits.map((l) => ({ key: l.key, label: l.label, used: l.used, limit: l.limit, remaining: l.remaining, unit: l.unit, resets_at: l.resetAt })),
      },
      account_usage: {
        unlimited: account.owner,
        pro_credits_left: account.balance?.pro ?? null,
        pack_credits_left: account.balance?.packs ?? null,
        pro_used_this_month: account.month?.pro?.used ?? null,
        pro_monthly_allowance: account.month?.pro?.granted ?? null,
        pro_resets_at: account.month?.pro?.resetAt ?? null,
        pro_ends: account.month?.pro?.ends ?? false,
        pack_credits_used_this_month: account.month?.packsUsed ?? null,
        month_since: account.month?.since ?? null,
        recent: recent.map(movementLine),
      },
      app_link: `${ctx.appOrigin}/compte#usage`,
    };
  },
  summarize: (o) => (o.owner_mode
    ? "Owner account: nothing is charged or counted. "
    : o.credits
    ? `Balance: ${o.credits.balance} credits. `
    : "Billing is disabled on this instance. ") +
    `Today: ${o.quotas.generations.used}${o.quotas.generations.limit === null ? "" : `/${o.quotas.generations.limit}`} generations, ` +
    `${o.quotas.assistance.used}${o.quotas.assistance.limit === null ? "" : `/${o.quotas.assistance.limit}`} assistance calls.` +
    (o.usage_limits.generations.mcq_exam.summary ? ` ${o.usage_limits.generations.mcq_exam.summary}.` : ""),
});
