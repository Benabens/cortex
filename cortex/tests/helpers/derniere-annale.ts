/**
 * Fixtures FICTIVES de la mise en page « dernière annale » (tests/exam-layout-derniere) : un examen
 * rédigé inventé de quatre exercices (français et anglais), écrit comme le modèle l'écrit (`\subq{N.k}`,
 * figure TikZ centrée légendée, `\rulelines`, « Indications : »), et les noms des annales FICTIVES
 * de tests/fixtures/annales/derniere. Aucun contenu de cours réel.
 */
import path from "node:path";

export const ANNALES_DIR = path.join(__dirname, "..", "fixtures", "annales", "derniere");

/** Fichier fictif → nom qu'il porte dans refs/ (le nom dit l'année et le genre, comme sur Moodle). */
export const ANNALES: [file: string, name: string][] = [
  ["xyz-final-2025.pdf", "XYZ-101_2025_examen_enonce.pdf"],
  ["xyz-final-2025-corrige.pdf", "XYZ-101_2025_examen_solution.pdf"],
  ["xyz-midterm-2026.pdf", "XYZ-101_2026_midterm_enonce.pdf"],
  ["xyz-final-2014-qcm.pdf", "XYZ-101_2014_final_qcm.pdf"],
];

const RAIL = String.raw`\begin{center}\begin{tikzpicture}[scale=1.2]\draw[thick] (0,0) -- (4,0) -- (4,1.6) -- cycle;\draw[fill=gray!30] (1.9,0.85) rectangle (2.6,1.3);\draw[->] (0.5,0) arc (0:22:0.5);\node at (1.2,0.2) {$\alpha$};\node[right] at (4,1.6) {$O$};\end{tikzpicture}\end{center}`;
const WHEEL = String.raw`\begin{center}\begin{tikzpicture}\draw[thick] (0,0) circle (1);\fill (0,0) circle (0.05);\draw (1,0) -- (1,-2);\draw[fill=gray!30] (0.7,-2) rectangle (1.3,-2.5);\node[right] at (1.3,-2.25) {$M$};\node at (0.3,0.3) {$R$};\end{tikzpicture}\end{center}`;

type Lang = "fr" | "en";
const T = {
  fr: {
    c: ["Chariot sur un rail incliné", "Roue et masse suspendue", "Oscillateur amorti", "Collision de deux palets"],
    e1: String.raw`Un chariot de masse $m = 2{,}4$~kg roule sans frottement sur un rail incliné d'un angle $\alpha = 17^\circ$ par rapport à l'horizontale. Il part du repos au point $O$, en haut du rail, et descend le long de la pente.`,
    q11: String.raw`Donnez l'expression de l'accélération du chariot le long du rail (voir Figure 1), puis sa valeur numérique.`,
    q12: String.raw`Donnez l'expression de la vitesse du chariot après une distance $d = 1{,}8$~m parcourue depuis $O$.`,
    mid1: String.raw`Un ressort de raideur $k = 310$~N/m est placé au bas du rail. Le chariot le comprime puis rebondit.`,
    q13: String.raw`En utilisant le résultat de la question 1.2, donnez la compression maximale du ressort.`,
    hint1: String.raw`Indications : $g = 9{,}81$~m/s$^2$ ; l'énergie élastique vaut $\frac12 k x^2$.`,
    e2: String.raw`Une roue de rayon $R = 0{,}35$~m et de moment d'inertie $I$ tourne autour d'un axe horizontal fixe. Un fil enroulé autour d'elle porte une masse $M$ qui descend.`,
    q21: String.raw`Donnez l'accélération angulaire de la roue.`,
    q22: String.raw`Donnez la tension du fil en fonction de $M$, $I$, $R$ et $g$.`,
    e3: String.raw`Une masse $m$ accrochée à un ressort de raideur $k$ subit une force de frottement visqueux $-b\dot x$.`,
    q31: String.raw`Écrivez l'équation du mouvement.`,
    q32: String.raw`Donnez la condition sur $b$ pour un régime pseudo-périodique.`,
    q33: String.raw`Comparez la pseudo-période à la période propre, en reprenant les questions 3.1 et 3.2.`,
    e4: String.raw`Deux palets de masses $m_1$ et $m_2$ glissent sans frottement sur une table et se heurtent de plein fouet.`,
    q41: String.raw`Le choc est élastique : donnez les vitesses après le choc.`,
    q42: String.raw`Le choc est mou : donnez la vitesse commune et l'énergie perdue.`,
    cap1: String.raw`\figcaption{Figure 1: le rail incliné et le chariot.}`,
    cap2: String.raw`\figcaption{Figure 2: la roue et la masse suspendue.}`,
  },
  en: {
    c: ["Cart on an inclined rail", "Wheel and hanging mass", "Damped oscillator", "Collision of two pucks"],
    e1: String.raw`A cart of mass $m = 2.4$~kg rolls without friction on a rail inclined at an angle $\alpha = 17^\circ$ to the horizontal. It starts at rest from point $O$, at the top of the rail, and moves down the slope.`,
    q11: String.raw`Give the expression of the cart's acceleration along the rail (see Figure 1), then its numerical value.`,
    q12: String.raw`Give the expression of the cart's speed after it has travelled $d = 1.8$~m from $O$.`,
    mid1: String.raw`A spring of stiffness $k = 310$~N/m is placed at the bottom of the rail. The cart compresses it, then bounces back.`,
    q13: String.raw`Using your result from question 1.2, give the maximal compression of the spring.`,
    hint1: String.raw`Hints: $g = 9.81$~m/s$^2$; the elastic energy is $\frac12 k x^2$.`,
    e2: String.raw`A wheel of radius $R = 0.35$~m and moment of inertia $I$ turns about a fixed horizontal axis. A string wound around it holds a mass $M$ that moves down.`,
    q21: String.raw`Give the angular acceleration of the wheel.`,
    q22: String.raw`Give the tension in the string in terms of $M$, $I$, $R$ and $g$.`,
    e3: String.raw`A mass $m$ attached to a spring of stiffness $k$ feels a viscous friction force $-b\dot x$.`,
    q31: String.raw`Write down the equation of motion.`,
    q32: String.raw`Give the condition on $b$ for an underdamped motion.`,
    q33: String.raw`Compare the pseudo-period with the natural period, using questions 3.1 and 3.2.`,
    e4: String.raw`Two pucks of masses $m_1$ and $m_2$ slide without friction on a table and collide head-on.`,
    q41: String.raw`The collision is elastic: give the velocities after the collision.`,
    q42: String.raw`The collision is perfectly inelastic: give the common velocity and the energy lost.`,
    cap1: String.raw`\figcaption{Figure 1: the inclined rail and the cart.}`,
    cap2: String.raw`\figcaption{Figure 2: the wheel and the hanging mass.}`,
  },
};

/** L'examen inventé, tel que le générateur l'enregistre (`\subq{N.k}`, `\rulelines`, légendes « Figure n: »). */
export function inventedExam(lang: Lang) {
  const t = T[lang];
  const q = (concept: string, points: number, statement: string, solution: string) => ({ category: "General", concept, points, statement_tex: statement, solution_tex: solution });
  return {
    title: lang === "fr" ? "Examen inventé" : "Invented exam",
    duration_min: 180,
    questions: [
      q(t.c[0], 25, [t.e1, RAIL, t.cap1, String.raw`\subq{1.1}{Acceleration}{8} ${t.q11}`, String.raw`\rulelines{4}`, String.raw`\subq{1.2}{Speed}{7} ${t.q12}`, String.raw`\rulelines{4}`, t.mid1, String.raw`\subq{1.3}{Spring}{10} ${t.q13}`, String.raw`\rulelines{6}`, t.hint1].join("\n"),
        [String.raw`\textbf{1.1} $a = g\sin\alpha \approx 2{.}87$~m/s$^2$.`, String.raw`\textbf{1.2} $v = \sqrt{2 a d} \approx 3{.}2$~m/s.`, String.raw`\textbf{1.3} $\frac12 k x^2 = m g h \Rightarrow x \approx 0{.}28$~m.`].join("\n\n")),
      q(t.c[1], 20, [t.e2, WHEEL, t.cap2, String.raw`\subq{2.1}{Angular acceleration}{10} ${t.q21}`, String.raw`\rulelines{5}`, String.raw`\subq{2.2}{Tension}{10} ${t.q22}`, String.raw`\rulelines{5}`].join("\n"),
        [String.raw`\textbf{2.1} $\ddot\theta = \frac{M g R}{I + M R^2}$.`, String.raw`\textbf{2.2} $T = \frac{M g I}{I + M R^2}$.`].join("\n\n")),
      q(t.c[2], 30, [t.e3, String.raw`\subq{3.1}{Equation}{8} ${t.q31}`, String.raw`\rulelines{3}`, String.raw`\subq{3.2}{Regime}{10} ${t.q32}`, String.raw`\rulelines{4}`, String.raw`\subq{3.3}{Pseudo-period}{12} ${t.q33}`, String.raw`\rulelines{5}`].join("\n"),
        [String.raw`\textbf{3.1} $m\ddot x + b\dot x + k x = 0$.`, String.raw`\textbf{3.2} $b < 2\sqrt{k m}$.`, String.raw`\textbf{3.3} $T' = T_0/\sqrt{1 - b^2/(4km)} > T_0$.`].join("\n\n")),
      q(t.c[3], 25, [t.e4, String.raw`\subq{4.1}{Elastic}{12} ${t.q41}`, String.raw`\rulelines{5}`, String.raw`\subq{4.2}{Inelastic}{13} ${t.q42}`, String.raw`\rulelines{5}`].join("\n"),
        [String.raw`\textbf{4.1} $v_1' = \frac{m_1 - m_2}{m_1 + m_2} v_1$, $v_2' = \frac{2 m_1}{m_1 + m_2} v_1$.`, String.raw`\textbf{4.2} $v = \frac{m_1 v_1}{m_1 + m_2}$.`].join("\n\n")),
    ],
  };
}
