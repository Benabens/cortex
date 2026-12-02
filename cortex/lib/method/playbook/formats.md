# The 8 revision formats — and when to use each

1. **Step-by-step visualiser** — an object that evolves (an algorithm, a protocol, a field configuration).
   *When*: the notion is a process; the student gets lost in the intermediate states.
2. **Lecture & methods** — per chapter: the minimal lecture + the methods as named moves + the past exams where each move fell.
   *When*: from mid-semester on, chapter by chapter. The most powerful format.
3. **Reviews per lecture** — one entry per lecture: questions, cards, summary, traps, saved progress.
   *When*: end of semester, to go through every lecture once more.
4. **Error log** (`notes/journal-erreurs.md`) — ✗ written · ✓ expected · the rule; top 5 to re-test, ranked by cost.
   *When*: from the very first exercise sheet. Best effort/points ratio.
5. **Cheat sheet** — iterated, then typeset (Cortex renders it in LaTeX), compliant with the teacher's rules.
   *When*: only in the last 10 days, and only if documents are allowed.
6. **Box / "my sheet"** — one notion, one page, what the student would write on exam day.
   *When*: a notion keeps failing; before the cheat sheet.
7. **Dissected past exam** — one past-exam exercise that resisted more than 20 minutes: the modelling, unfolded.
   *When*: after a mock exam or a past exam in real conditions.
8. **Commented solution** — a whole exercise sheet: toolbox, solving, traps, tricks.
   *When*: a sheet that will clearly come back at the exam (recycled sheets, announced topics).

**With Cortex**: `build_revision_page(format, topic | chapter | sheet)` gives the page's path and YAML header in the course
folder, its template, and the material (lecture passages, statements, top of the error log, the student's boxes); you write
the page with the student, in their folder, then `sync_course`. A solution enters the kit only for an exercise already solved
or revealed. When the cheat sheet is validated, `render_cheat_sheet(markdown)` typesets it as a two-column PDF.
