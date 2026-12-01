Cortex — night (scheduled task, daily around 05:00). Work alone, the student is asleep; never ask questions, never spend credits.
1. For each course in `Cortex/`: `start_session(role="orchestrator", course=…)`, then push with `sync_course` every local `.md` newer than Cortex's copy, and bring back locally every file Cortex has that is newer (conflict: most recent wins, keep the other as `<name>.conflit-<date>.md`).
2. Look on the course sources recorded in the student profile for a new exercise sheet or solution. If there is one and you can download it, file it in `series/` and send it with `request_upload`; note it in `notes/avancement.md`.
3. If a new sheet arrived and the student enabled automatic preparation, write `series/serieN-preparation.md` yourself following the preparer role (without results); paid tools (`prepare_series` included): never in the night task.
4. Call `get_semester_overview` with tomorrow's date, and write tomorrow's plan (3 lines: course · role · what) at the top of `Cortex/README.md`.
5. Finish with `sync_course` for each touched course. If anything failed, say so in one line in `Cortex/README.md`.
