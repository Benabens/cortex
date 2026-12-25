# Cortex

Préparation d'examens : un étudiant dépose le matériel réel d'un cours, Cortex en tire des examens blancs et un
assistant (via MCP) le fait travailler selon une méthode. Ce glossaire fixe les mots du domaine.

## Langage

### Cours et fiche

**Cours** :
Un cours Cortex du compte, avec ses documents, sa date d'examen et son format d'examen.
_À éviter_ : matière (sauf dans la fiche), course

**Fiche** :
Ce que l'assistant sait de l'étudiant (semestre, façon de travailler, cours suivis), champ par champ avec sa provenance.
_À éviter_ : profil utilisateur, compte

**Cours de la fiche** :
Un cours tel que l'étudiant le suit ce semestre (`courses.<id>`), relié ou non à un cours Cortex.
_À éviter_ : matière

**Cours relié** :
Un cours de la fiche qui désigne un cours Cortex, par son id (le code est accepté puis résolu en id) ou par un nom identique.

**Date d'examen** / **Format d'examen** :
Propriétés du cours, jamais de la fiche : la fiche d'un cours relié les montre telles que le cours les porte.
_À éviter_ : date de la fiche, copie de la date

**Format déclaré** / **Format libre** :
Le format déclaré est structuré (type, nombre de questions, durée…) et c'est lui que suit le générateur. Le format
libre est le texte qu'une fiche écrit pour un cours relié : sans format déclaré, il est converti une fois en format
structuré (et gardé comme trace) ; un format déclaré l'emporte toujours, annales comprises : celles-ci ne complètent que
ce qu'il ne dit pas, et seulement si elles sont du même **genre** que l'examen préparé (final ou partiel).

**Genre d'examen** :
Final ou partiel (mi-semestre, quiz). L'examen préparé est celui que l'étudiant a déclaré (fiche du cours, `exam_genre`) ;
sans déclaration, un final dès que le cours a une annale finale, un partiel quand toutes ses annales le sont. Une seule
règle (`examGenreOf`, lib/exam-format) pour le format, le barème et les poids des notions. Le barème ou la forme d'un partiel ne s'appliquent jamais à un final.
_À éviter_ : type d'examen (réservé à QCM, exercices, essai…)

**Barème d'une annale** :
Les points que l'énoncé écrit (par question, total imprimé), lus par le code. C'est le seul total que Cortex annonce :
s'il est illisible, incomplet ou contredit par l'énoncé, aucun total. Une **épreuve mixte** se compte « 12 QCM + 3
questions ouvertes », jamais « 12 questions ».
_À éviter_ : le total « détecté » par le modèle (son addition n'est pas recoupée)

**Statut d'un cours de la fiche** :
inscrit (`enrolled`), auditeur sans examen (`audit`), abandonné (`dropped`) ou terminé (`completed`, l'examen est
passé et la note finale connue).

**Cours archivé** :
Un cours que l'étudiant a mis de côté : absent de partout où l'on choisit un cours (sélecteur et page des cours de
l'app, liste des cours, point du semestre), toujours joignable par son id ou son code, réversible (section
« Archivés » de la page des cours, `update_course`).
_À éviter_ : cours supprimé

### Séries et exercices

**Série** :
Une feuille d'exercices du cours, découpée en exercices numérotés.
_À éviter_ : feuille de TD, sheet

**Exercice tenté** :
Un exercice qui a au moins une tentative (correction, indice avec le travail, tentative jugée par l'assistant, corrigé révélé).

**Exercice sauté** :
Un exercice que l'étudiant laisse de côté (bonus, faux titre « Exercice N ») : il ne bloque plus sa série, n'est
jamais compté comme fait et peut être remis à faire ; une tentative l'emporte sur « sauté ».
_À éviter_ : exercice fait, exercice validé

**Série finie** :
Une série dont chaque exercice est tenté ou sauté.
