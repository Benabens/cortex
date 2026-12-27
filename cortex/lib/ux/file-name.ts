/**
 * Nom de fichier → nom qui se lit (Sources, Recherche) : « DEMO-101_final_2025.pdf » devient
 * « Final » (l'année est dite à côté), « refs/partiel-orvelle-2021.pdf » « Partiel orvelle 2021 ».
 * Le nom exact reste dans l'attribut `title` et dans les libellés accessibles, qui désignent un
 * fichier sans ambiguïté.
 *
 * Seul un nom d'un seul tenant (sans espace) est retouché : un vrai titre (« Loi semi-définie »)
 * garde ses traits d'union. Un trait d'union entre deux chiffres (« 2024-2025 ») ou après un sigle
 * (« CS-202 ») reste aussi.
 */
const EXT = /\.(pdf|md|markdown|tex|txt|html?|ipynb|py|docx?|pptx?|odt|rtf|zip|csv|json|c|cc|cpp|h|hpp|java|js|ts|jl|r|m|sql|png|jpe?g)$/i;

/** « DEMO-101 », « demo101 », « Demo 101 » : la même clé, pour reconnaître le code du cours en tête. */
const codeKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export function readableName(raw: string, opts: { courseCode?: string | null; year?: number | null } = {}): string {
  // Un nom venu d'un Mac arrive souvent décomposé (« e » + accent) : recomposé, il s'affiche et se traite bien.
  const nfc = raw.normalize("NFC");
  const base = nfc.split("/").pop() ?? nfc;
  if (/\s/.test(base.trim())) return base.trim(); // déjà un titre
  let name = base.replace(EXT, "");

  // Code du cours en tête (« DEMO-101_… ») : il est déjà dans le sélecteur de cours.
  const key = opts.courseCode ? codeKey(opts.courseCode) : "";
  if (key.length >= 3) {
    const parts = name.split(/[-_.]+/);
    for (const n of [1, 2]) {
      if (parts.length > n && codeKey(parts.slice(0, n).join("")) === key) {
        const head = new RegExp(`^(?:[A-Za-z0-9]+[-_.]+){${n}}`);
        name = name.replace(head, "");
        break;
      }
    }
  }

  name = name
    .replace(/_+/g, " ")
    // Trait d'union de mots (« partiel-orvelle ») → espace ; gardé entre chiffres et après un sigle.
    .replace(/(?<=[a-zà-ÿ])-+|-+(?=[a-zà-ÿ])/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // L'année est affichée à part : on ne la répète pas en fin de nom.
  if (opts.year) {
    const without = name.replace(new RegExp(`\\s${opts.year}$`), "").trim();
    if (without) name = without;
  }
  if (!name) return base;
  return name.charAt(0).toUpperCase() + name.slice(1);
}
