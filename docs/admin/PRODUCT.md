# Product

> Contexte impeccable de la console `/admin` de Cortex (surface interne, propriétaire seul).
> L'interview du flux `init` est remplacée par le brief de Ben du 05/12/2026 (« admin v2 »),
> qui répond à chaque question et demande explicitement de ne pas valider le design étape par étape.

## Register

product

## Users

Un seul : Ben, fondateur de Cortex, sur un Mac à grand écran, le soir ou le matin avant les cours.
Il ouvre la console pour savoir en dix secondes si l'entreprise va bien (argent, croissance, coûts IA,
pannes), puis creuse un point précis : un compte, une cohorte, un taux d'échec, un paiement.
Il est à l'aise avec les chiffres (maths, probas) : pas de vulgarisation, de la densité.
Le mobile sert à jeter un œil, pas à travailler.

## Product Purpose

Piloter la rentabilité et la santé de Cortex compte par compte. Règle économique : chaque compte reste
en bénéfice (dépense IA < encaissé Stripe), sous un plafond IA global. La console réussit quand Ben
voit un problème (compte en perte, pic d'échecs, plafond qui approche) avant qu'il coûte, et peut
remonter de n'importe quel chiffre jusqu'aux lignes qui le composent.

## Brand Personality

Précis, honnête, calme. Le ton d'un tableau de bord de salle de marché bien tenu : des chiffres datés,
sourcés, sans adjectifs. Aucun chiffre inventé ; une donnée absente s'affiche comme absente, avec ce
qu'il faut pour l'obtenir.

## Anti-references

- Les dashboards SaaS génériques : grille de cartes-métriques identiques à ombre portée, hero metric
  avec dégradé, glassmorphism, camemberts.
- Les « admin templates » (sidebar à icônes colorées, badges partout, graphiques arc-en-ciel).
- Les fonds blancs (Ben les déteste) et le crème « bon goût » de 2026.

## Design Principles

1. Le chiffre d'abord : chaque écran mène par ses nombres, en chiffres tabulaires, et la décoration recule.
2. Toujours sourcé : chaque valeur dit d'où elle vient (Postgres, Stripe, PostHog) et comment elle est calculée.
3. Comparer, pas constater : un chiffre vient avec sa période précédente et sa tendance.
4. Du chiffre à la ligne : tout agrégat s'explore jusqu'aux comptes, paiements ou jobs qui le composent.
5. Familiarité gagnée : les gestes de Stripe, Linear et Vercel (période, ⌘K, raccourcis, URLs partageables).

## Accessibility & Inclusion

WCAG 2.1 AA : contraste ≥ 4,5:1 sur le texte, aucune information portée par la couleur seule (signe,
icône, libellé), navigation complète au clavier (focus visible, info-bulles au focus), tableau
équivalent pour chaque graphique, `prefers-reduced-motion` respecté.
