import { completeJson, hardTaskEffort, LONG_OUTPUT_MAX_TOKENS } from "@/lib/llm";
import { factNumbers } from "@/lib/course-grounding";
import { DATA_RULE, dataBlock, sanitizeCorpus } from "@/lib/prompt-safety";
import type { CourseFact } from "@/lib/qcm-facts";

const FACT_CHECK_SCHEMA = {
  type: "object",
  properties: {
    checks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          index: { type: "integer", description: "Le numéro (F…) du fait contrôlé." },
          verdict: { type: "string", description: "keep | fix | drop" },
          statement: { type: "string", description: "Si fix : le fait réécrit, EXACT, en une phrase autonome de 30 mots au plus, qui ne dit rien que le passage n'établisse. Vide sinon." },
          why: { type: "string", description: "Court : ce qui est inexact ou non établi. Vide si keep." },
        },
        required: ["index", "verdict", "statement", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["checks"],
  additionalProperties: false,
} as const;

/**
 * FAITS CONTRÔLÉS AVANT D'ÊTRE DES CLÉS (CORTEX_KEYS_CONFIRMED=1). Banc QCM ML du 24-25/11 (Opus 5.5) :
 * deux questions sur 23 revenaient fausses à chaque passage parce que le fait lui-même l'était —
 * « ‖w‖²/(2C) est l'inverse de la marge » (raccourci d'une diapositive : la marge vaut 2/‖w‖, le terme
 * varie comme l'inverse de son CARRÉ), et des chiffres de LDA recopiés de travers. Le correcteur à
 * l'aveugle résout « avec les définitions du cours » et retrouvait la même clé fausse. Ici, chaque
 * fait est relu par un expert de la matière contre son passage : gardé, réécrit exact, ou écarté.
 * Un nombre du fait absent de son passage et des extraits l'écarte sans modèle. Rend, pour chaque
 * fait, l'énoncé à garder (inchangé ou réécrit), ou null s'il est écarté. Contrôle en échec : une
 * erreur (lib/qcm-facts ignore alors le groupe et ne garde pas ses faits), jamais un fait non relu.
 */
export async function checkFacts(facts: Pick<CourseFact, "notion" | "statement" | "passage">[], extracts: Map<string, string>, lang: string): Promise<({ statement: string } | null)[]> {
  const result: ({ statement: string } | null)[] = facts.map(() => null);
  const numbered = facts.map((f, i) => ({ f, i })).filter(({ f }) => {
    const source = `${f.passage}\n${extracts.get(f.notion) ?? ""}`;
    return factNumbers(f.statement).every((n) => new RegExp(`(?<![\\d.,])${n}(?![\\d])`).test(source));
  });
  if (!numbered.length) return result;
  const prompt = [
    `Tu es un expert de la matière de ce cours. Chaque FAIT ci-dessous (F1, F2…) deviendra la bonne réponse d'une question à choix d'examen : une clé fausse ou discutable pénalise l'étudiant qui connaît la matière. Contrôle chaque fait contre son PASSAGE du cours et contre ta connaissance de la matière.`,
    `VERDICT :`,
    `  - keep : le fait dit EXACTEMENT ce que le passage établit, et il est exact pour un spécialiste (exposants, constantes, proportionnalités, signes, conditions de validité, chiffres).`,
    `  - fix : le passage établit bien la chose, mais le fait la déforme (exposant ou facteur perdu, proportionnalité inventée, condition oubliée, chiffre changé, deux notions confondues), OU le passage lui-même n'est qu'un raccourci approximatif (« correspond à l'inverse de la marge » quand la marge vaut 2/‖w‖) : statement = le fait réécrit EXACT, sans rien ajouter que le passage n'établisse.`,
    `  - drop : le passage n'établit pas le fait ; ou il n'est vrai que sous une condition ou une convention que le cours ne donne pas (données particulières, départage, notation) ; ou il est contesté. Dans le doute : drop.`,
    `  - LANGUE de statement : ${lang}.`,
    "",
    DATA_RULE,
    ...numbered.map(({ f }, i) => [
      `F${i + 1}. Notion : ${sanitizeCorpus(f.notion).slice(0, 120)}`,
      `   Fait : ${sanitizeCorpus(f.statement)}`,
      dataBlock(`PASSAGE DU COURS — F${i + 1}`, [{ src: "passage", text: f.passage }]),
    ].join("\n")),
    "",
    `Réponds UNIQUEMENT avec {"checks":[{"index":1,"verdict":"keep","statement":"","why":""}]}, un objet par fait.`,
  ].join("\n");
  const out = await completeJson<{ checks: { index: number; verdict: string; statement: string; why: string }[] }>(
    { prompt, model: "opus", effort: hardTaskEffort("checkFacts"), maxTokens: LONG_OUTPUT_MAX_TOKENS, timeoutMs: 600_000, json: { schema: FACT_CHECK_SCHEMA } },
    { check: (v) => (Array.isArray(v?.checks) ? null : "le champ « checks » (tableau) manque") },
  );
  const byIndex = new Map(out.checks.filter((c) => Number.isInteger(c?.index)).map((c) => [c.index, c]));
  numbered.forEach(({ f, i }, k) => {
    const c = byIndex.get(k + 1);
    const verdict = typeof c?.verdict === "string" ? c.verdict.trim().toLowerCase() : "";
    if (verdict === "keep") result[i] = { statement: f.statement };
    else if (verdict === "fix") {
      const statement = typeof c?.statement === "string" ? c.statement.replace(/\s+/g, " ").trim() : "";
      if (statement) result[i] = { statement };
    }
    // drop, ou fait sans verdict : écarté (null)
  });
  return result;
}
