# Implementation progress

Running log of what's built, what's verified, and what's next.
FR, NFR and TC ids refer to the project report.

## Status

| Phase | Scope | Status |
|---|---|---|
| 1. Foundation | Compose (db, api, web/Caddy), Prisma 7 schema + migration, seed, `.env.example` | ✅ Done |
| 2. Auth & RBAC | Login/logout, 5-failure lockout, rate limits, Postgres sessions, Origin-header CSRF check, role guard, ownership checks, audit extension, restricted `exam_app` DB role, user admin | ✅ Done, tested |
| 3. Question bank & import | CSV/XLSX/JSON, extension+MIME+content checks, 5 MB / 2000 rows, per-type row validation, duplicate detection, preview → one-transaction confirm, search, versioned edit, locked-question copy | ✅ Done, tested |
| 4. Exams & attempts | Exam CRUD, publish rules + question locking, enrolment (list or CSV), start window, server deadline, autosave, recovery, heartbeat/reconnect, submit, 30 s auto-submit job | ✅ Done, tested |
| 5. Results, monitoring, reports | Objective scoring, blind descriptive grading, per-exam approval, scorecards, browser + server events, suspicion score + incidents, reviewer decisions, exam/question/topic reports + CSV, audit viewer | ✅ Done, tested |
| 6. Web UI | One React app, role-based navigation, design tokens (light + dark) | ✅ Done, walked through in a browser |
| 8. Batches & enrolment | `User.batch`, Students page grouped by batch (edit, move, rename batch, deactivate), batch dropdowns, CSV student upload, checkbox enrolment by batch | ✅ Done, tested |
| 9. Exam integrity UX | Auto-fullscreen on Start/Resume, fullscreen gate overlay, copy/cut/paste/right-click blocked, shared bottom toast warnings, warning counter | ✅ Done, browser-checked |
| 10. UX overhaul | Exam lifecycle (Draft → Scheduled → Live → Marking → Results out) with stepper + "next step" panel, role Overview pages, setup checklist, live monitor, clickable attempt detail, marking queue, student instructions + navigator | ✅ Done, tested (73 tests) + full browser walkthrough |
| 11. Live proctoring | System check (camera, mic test, one face/no phone, entire-screen share), devices enforced during the exam, on-device face/phone/gaze/voice detection with snapshots, WebRTC live view (camera, screen, mic) for admin/invigilator, block/unblock/terminate/reopen | ✅ Done, 85 API + 6 web tests, two-browser walkthrough |
| 12. AI duplicate detection | Question-paper upload into the bank or straight into a draft exam, all-MiniLM-L6-v2 embeddings (vendored, onnxruntime-node), duplicate verdicts with reasons, review decisions (import / skip / use existing), exam-paper and bank scans, audit of AI flags and decisions | ✅ Done, 110 API tests, calibrated P 0.95 / R 0.90 |
| 13. AI gadget detection | YOLOv8n in the browser (onnxruntime-web), phone / tablet / laptop / second screen, 2-of-4 frame rule, annotated evidence photo, `GADGET_DETECTED` (5 pts), live proctor alert, Gadget evidence page, system check refuses gadgets | ✅ Done, unit + e2e |
| 14. End-to-end + recordings | Playwright journey across all five roles on the production build, access checks per role, one MP4 per role in `e2e/recordings/` | ✅ Done, 12 e2e tests |
| 7. Verification | 56 API tests (TC-01…TC-24 + auth matrix + security), 88% line coverage; browser walkthrough of the full flow | ✅ Done |

## Not yet done

- [ ] **Run `docker compose up --build` on the Mac.** The images haven't been built yet (the sandbox can't pull images or Prisma binaries). Everything they run was tested directly, including the production web build and `node dist/server.js`. New in the images: `onnxruntime-node` (CPU binaries for linux x64 and arm64 are in the npm package) and two vendored models (`api/models`, `web/ai-models`, about 36 MB together).
- [ ] Try gadget detection with a real webcam and a real phone and tablet. The e2e tests use a drawn student and phone; tablet, laptop and second-screen rules are unit-tested with synthetic detections, because YOLOv8n does not recognise drawn tablets or laptops.
- [ ] Load test for NFR-06 (p95 < 300 ms at 100 concurrent saves). Write a k6 script against `PUT /api/student/attempts/:id/answers/:qid`.
- [ ] NFR-09 usability walkthrough with a person who hasn't seen the app.
- [ ] Restore test: `scripts/backup.sh`, then `scripts/restore.sh` into a fresh `docker compose` stack.
- [ ] Update the report: fill the "Actual result" column of Table 18, and apply the scope changes listed below.

## Report changes needed (AI features, 2026-12-08)

- **Scope (1.6.1):** add "AI duplicate-question detection on upload" and "AI detection of phones, tablets, laptops and second screens on the student camera, logged with photo evidence". Neither makes decisions on its own.
- **FR additions:** FR-24 the system shall compare uploaded questions with the bank and the file using a sentence-embedding model and highlight likely duplicates with reasons. FR-25 the faculty member shall decide per flagged row to import, skip, or reuse the bank question. FR-26 the system shall detect electronic devices on the camera and log each sighting with device type, confidence and an annotated photo. FR-27 admins and invigilators shall be able to browse gadget evidence by exam and device.
- **Table 14:** new signal `GADGET_DETECTED`, weight 5 (replaces `PHONE_DETECTED`, kept for old rows).
- **4.5 / Table 10:** `Question.embedding` (real[384]), `ImportBatch.duplicates` (json), `ImportBatch.examId`, `Event.detail` (json). Migration `0005_ai_duplicates_gadgets`.
- **Chapter 5:** describe `lib/embeddings.ts` (WordPiece tokenizer, mean pooling, L2 norm), `lib/duplicates.ts` (score formula, cut-offs, calibration), `web/src/proctor/gadgets.ts` (letterbox, YOLOv8 decoding, NMS, device rules, temporal rule, annotated snapshot).
- **Chapter 6:** duplicate detector evaluation on 40 labelled pairs (precision 0.95, recall 0.90 at 0.80), e2e journey with recordings per role, access matrix for the new endpoints.
- **Model licences:** all-MiniLM-L6-v2 Apache-2.0. YOLOv8n AGPL-3.0 (Ultralytics), fine for an academic prototype, needs a licence decision before commercial use (Chapter 7).

## Report changes needed (from simplifications)

**Scope change: live proctoring is now in scope.** Section 1.6.2 lists "live video proctoring, face recognition" as excluded. It is now included as live viewing plus on-device detection. There is no face *recognition* (identity matching) and no session recording. Update 1.6.1/1.6.2, add the new events to Table 14, and describe the WebRTC + detection design in Chapters 4–5. Add a privacy note: streams are browser-to-browser and not stored. The only stored media is a 320 px JPEG per phone/face violation, and students must tick "I agree to be proctored".

| Report section | Change |
|---|---|
| 1.6.1 / 3.2 / Table 8 | Five roles. Super Administrator removed; Admin owns settings. |
| 4.4.3 Fig 6, Table 10 | Attempt status = `IN_PROGRESS / SUBMITTED / AUTO_SUBMITTED`. Result status = `DRAFT / APPROVED`. "Disconnected" is an event, not a state. |
| 4.4.4, 5.3.7 | Weights are fixed defaults (Table 14) and copied into each incident, not set per exam. |
| 4.5 | Roles stored as an enum array on `user`, so no role or junction table. |
| 5.3.1 | Session ID stored by `connect-pg-simple` (raw sid, not a hash). `Secure` cookie on because Caddy serves HTTPS. |
| 5.3.6 | All-or-nothing multiple choice. Optional partial marks removed. |
| Table 9 (CSRF) | SameSite=Lax cookie + Origin-header check on state-changing requests (no token). |
| 5.3.4 | Content check: XLSX must start with the zip signature; CSV/JSON must decode as UTF-8 with no binary or executable header. |
| FR-18 | Approval is per exam (one action publishes all results) and requires every descriptive answer to be marked. |
| 3.5 | Prisma 7 with the `pg` driver adapter. |

## Log

### 2026-12-08 (AI duplicate detection, AI gadget detection, e2e + recordings)
- **Upload question paper** (renamed from Import): pick "Question bank only" or a draft exam. Uploading into an exam puts the confirmed questions on its paper in file order (`ImportBatch.examId`). Only the exam's creator or an admin can target an exam, and only while it is a draft.
- **AI duplicate check** (`api/src/lib/embeddings.ts`, `lib/duplicates.ts`, `modules/duplicates.ts`): all-MiniLM-L6-v2 int8 ONNX vendored in `api/models`, run with onnxruntime-node. Own BERT WordPiece tokenizer, identical token ids to Hugging Face on the reference strings, embeddings within cosine 0.996 of the Python reference. Inference is one text at a time because int8 dynamic quantisation would otherwise make a vector depend on its batch neighbours.
- Scoring was calibrated on 40 hand-labelled pairs (paraphrases vs. look-alike but different questions such as FIFO/LIFO, 403/404, SSH/HTTPS port). Wording similarity and model-answer similarity added no ranking power, so they are shown as reasons only.
- Import preview: AI-flagged rows are highlighted with the matched question and reasons, and each gets a decision. Confirm accepts `{ decisions: { CODE: IMPORT | SKIP | USE_EXISTING } }`. The audit row stores `skippedAsDuplicate`, `usedExisting` and `aiFlagged`.
- Scans: `GET /api/questions/duplicates` (bank) and `GET /api/exams/:id/duplicates` (paper), faculty and admin only. Embeddings are cached in `Question.embedding`, computed lazily for old questions, and cleared when a question's wording changes. Embeddings are left out of normal queries and audit rows.
- **AI gadget detection** (`web/src/proctor/gadgets.ts`): YOLOv8n ONNX vendored in `web/ai-models`, onnxruntime-web WASM served from `/ort`. Runs every 1.5 s beside the face model (CenterNet object detection is switched off: it did not see phones that YOLOv8n found at 0.5–0.8). Annotated 640 px evidence frame. `GADGET_DETECTED` events carry `detail` (device, label, confidence, box), validated by the API.
- New **Gadget evidence** page (admin, invigilator) and `GET /api/evidence`. Live proctoring shows a red alert and the photo in the feed. The attempt timeline and the incident review show the device and photo.
- System check: gadgets block the start, like an extra face.
- Talking rule: "voice" is now the share of mic samples since the last frame (≥ 50 %), not a count, so slow devices no longer turn short sounds into talking flags.
- **E2E** (`e2e/`): Playwright journey across all five roles plus access checks, 12 tests, green on both the dev server and the production build (`vite build` + `node dist/server.js`). Recordings: `npm run record` → `e2e/recordings/1-faculty.mp4 … 5-admin.mp4`.
- Fixes found while testing: Vite pre-bundling broke onnxruntime-web (excluded in `vite.config.ts`). The production bundle needs the ORT glue path set explicitly.

### 2026-11-29 (proctor grid)
- Live proctoring tiles now show each student's **screen with their camera inset** (picture-in-picture), plus a per-tile **Mic on / Mic off** button. Several students can be listened to at once. The open student panel's Listen button shares the same state. Verified with two students writing at once: both tiles live, both mics playing, muting one leaves the other on.

### 2026-11-29 (tags, ML/DL question bank, video connection)
- **Question tags** (migration `0004_question_tags`): `Question.tags` is a lowercase, hyphenated list. Existing questions were backfilled with their topic and category. Import accepts a `tags` column (`;`, `,` or `|` separated); untagged rows get topic + category. Tags can be edited on the question.
- **Filter by tags** in the question bank and the exam question picker: click tag chips (a question must have every selected tag), with counts. **Select all N shown** / **Unselect shown** add a whole filtered set to an exam.
- **30 new seed questions** (machine learning, deep learning, NLP, computer vision) tagged by subject, subtopic and difficulty (`easy`/`medium`/`hard`), in `api/prisma/seed-questions.ts`. The bank now has 36. `fixtures/ml_questions.csv` has 5 more to try the import with tags.
- **Video connection, second fix:** waiting for all candidates (up to 3 s) could send an offer with none on Macs with several network interfaces. Now each side sends after ~1.5 s, trickles later candidates, and queues early ones until ready. Added Google STUN servers. The proctor panel shows ICE state and the route (`host ↔ host` = same network). Verified with the student and proctor in separate browser processes.

### 2026-11-29 (proctoring fixes)
- **Black video / no audio for proctors:** network candidates could arrive before the other side was ready and were dropped, so the connection never completed. WebRTC now uses non-trickle ICE (all candidates sent inside the single offer/answer). The proctor view shows the connection state and has a **Reconnect video** button.
- **Listen to microphone:** now plays through a dedicated audio element started by the click, with a clear message if the browser blocks it.
- **Proctor note not shown:** notes were only sent with the Block click. Added **Send message** (works while writing or paused). The latest note is read from the audit log, so it survives a student reload.
- **Phone detection:** a phone held in a hand often scored below the cut-off. It now accepts "cell phone" at ≥ 0.22 or "remote" at ≥ 0.35 (a common mix-up for phones), needs 2 sightings in 4 frames, and the object model runs on every frame.
- **Lost warnings:** browser events were batched every 3 s and could be lost if the proctor ended the exam. Each event is now sent immediately (with retry if offline).

### 2026-11-29 (live proctoring)
- **System check before start/resume** (`web/src/pages/SystemCheck.tsx`): camera on; microphone must be *heard* (level meter); exactly one face and no phone for 3 frames; **entire screen** shared (windows and tabs are rejected); agreement checkbox. Start stays disabled until all pass.
- **During the exam**: camera, mic and screen must stay on. If one stops, it is flagged (`CAMERA_OFF` / `MIC_OFF` / `SCREEN_SHARE_STOPPED`, 3 pts each) and an overlay hides the questions until the student turns it back on. The timer keeps running.
- **On-device detection** (`web/src/proctor/detector.ts`, `judge.ts`) with `@vladmandic/human`. The BlazeFace, FaceMesh and CenterNet models are served from `/models`, so there are no third-party calls. Rules: no face 3 s (3 pts), 2+ faces 2 s (3), phone in 2 of 3 frames (5, 15 s cooldown), head turned > ~25° for 3 s (1), voice for 3 s (1, 20 s cooldown). Phone and face violations attach a small JPEG as evidence. Every flag shows a toast to the student and feeds the existing score / incident logic.
- **Live view** (`/exams/:id/proctor`, admin + invigilator): a tile per writing student with live camera, flag points and counts. Click a tile to see their screen, listen to their mic and follow the live flag feed. Media is WebRTC browser-to-browser; the API (`api/src/live.ts`, WebSocket `/api/live`) only relays signalling and pushes flags, presence and status. There's no TURN server, so viewing works on the same machine or LAN.
- **Proctor controls** (`api/src/modules/proctor.ts`, all audited, none automatic):
  - Block (pause: timer frozen, questions hidden, optional note) and Unblock (resume with the same time left).
  - End exam (submit now, "Ended by proctor").
  - Reopen any finished attempt (ended, timed out or submitted) with its remaining time plus optional extra minutes. Warnings and flag points carry over. The student goes through the system check again.
- Schema: migration `0003_proctoring` (new event types, `Attempt.blockedAt / pausedRemainingMs / endReason / reopenCount`, `Event.snapshot`).
- Verified in two headless browsers (fake camera, a generated audio file as the microphone, stubbed entire-screen share): the invigilator sees the student's camera and screen live; no-face and talking flags arrive live; block, unblock, end and reopen work end to end; warnings persist across reopen; the snapshot appears on the attempt timeline.
- Known limits: viewing across different networks needs a TURN server. Detection runs about every 0.8 s and uses the GPU (WebGL). Looking-away and talking are the noisiest signals, so they carry 1 point each.

### 2026-11-29 (UX overhaul)
- Every exam now follows one visible lifecycle: **Draft → Scheduled → Live → Marking → Results out** (`api/src/modules/overview.ts` `phaseOf`). Each exam page shows a stepper and a "Next step" panel saying what to do and who does it.
- Each role gets a home page: an **Overview** for admin, faculty and invigilators (what needs attention, with buttons that go straight there) and **Marking** for evaluators.
- The exam page is organised around the lifecycle: a **Setup checklist** (Details → Questions → Students → Publish), a **Live monitor** that refreshes every 10 s, **Submissions**, and a **Report**.
- New **attempt detail page** (click any submission). It shows the score out of the maximum, each answer against the key, evaluator marks, inline marking for admins, and the activity timeline with per-event weights.
- Activity is now shown for every attempt, even below the incident threshold (e.g. "score 9 / 10 · tab switch ×2"). This explains why no incident opened: one opens only at 10.
- Fixed: events raised in the last few seconds before Submit were lost (the buffer is now flushed before submitting).
- Fixed: a false "page reloaded" warning in dev mode.
- Every score is shown as `x / max (%)`.
- Students: My exams is split into In progress / Available now / Upcoming / Completed. An instructions screen with a checkbox comes before Start. The exam screen has a question navigator. Results expand to show each question's mark.
- Faculty can now enrol students (needed to finish setup without waiting for an admin). Report change: FR-12 covers administrators **and faculty**.
- Navigation trimmed per role: Import moves inside the Question bank, and Users becomes "Staff accounts" (students live on the Students page).

### 2026-11-29 (batches, fullscreen, warnings)
- Added `batch` to users (migration `0002_user_batch`). The seed backfills batches for existing demo students (`BSIT-2026-A`, `BSIT-2026-B`) and adds 4 more students.
- New **Students** page (admin): students grouped by batch, with collapsible groups, search, inline edit (name, batch, password reset), deactivate/reactivate, and batch rename.
- Batch dropdown (existing batches, "No batch", or "+ New batch…") when creating or editing a student and when uploading students by CSV (`name,email[,batch]`, one initial password).
- **Enrolment tab** is now a checkbox list grouped by batch. Ticking a batch ticks all its students, and unticking one student leaves the batch partially ticked. Saving sets the exact enrolled list (`PUT /api/exams/:id/enrolments`). Students who already started are never removed. CSV-of-emails enrolment is still available.
- Batch is shown in exam results and added to the candidates CSV export.
- Exam screen: fullscreen starts from the Start/Resume click (browsers only allow fullscreen from a click). If the student leaves fullscreen or reloads, an overlay blocks the questions until they return. Copy, cut, paste and right-click are blocked. Every restricted action is recorded and shown as a warning in a shared toast at the bottom of the screen. A warning counter sits in the exam header.

### 2026-11-29
- Scaffolded the monorepo: `api/` (Express 5, TypeScript, Prisma 7, Zod) and `web/` (React 19, Vite).
- Prisma engines can't be downloaded inside the build sandbox, so `prisma generate` and the initial migration were produced on the Mac. The Prisma 7 runtime needs no binaries, so the API runs and is tested in the sandbox.
- Wrote API tests for TC-01 to TC-24, plus a role × endpoint matrix, an origin check, a check that no answer keys leak to candidates, ownership checks, an audit-immutability test against the real `exam_app` role, and a test that password hashes never reach audit rows. 56/56 pass, 88% line coverage.
- Built the UI on a token layer (`tokens.css`: primitives → semantic, with dark mode). Components use semantic tokens only.
- Browser walkthrough passed: faculty imports (1 bad row correctly rejected), builds and publishes an exam; student answers, reloads mid-exam (answers restored), submits; evaluator marks the essay; admin approves; student sees 11/17 with feedback. API ran as the restricted `exam_app` role throughout.
- Known behaviour: candidates see answer options in a stable but non-original order (ordered by option id). This is harmless and acts as a light shuffle. Add an `order` column if the original order matters.
