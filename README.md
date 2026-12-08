# Secure Role-based Online Examination System

A web app for running timed online exams. It supports question-paper upload with an AI duplicate check, server-owned timers, automatic and manual marking, result approval, live proctoring with AI gadget detection, suspicious-activity review, and an append-only audit log.

| Layer | Technology |
|---|---|
| Frontend | React 19, TypeScript, Vite, plain CSS with design tokens (`web/src/styles/tokens.css`) |
| Backend | Node 22, Express 5, TypeScript, Zod |
| Database | PostgreSQL 16 via Prisma 7 (driver adapter, no query-engine binary at runtime) |
| Sessions | `express-session` stored in Postgres, HTTP-only / Secure / SameSite cookies |
| Deployment | Docker Compose: `db`, `api`, `web` (Caddy serves the app on port 8080 and proxies `/api`) |

## Run with Docker (one command)

```bash
cp .env.example .env        # then change every password/secret in .env
docker compose up --build
```

Open **http://localhost:8080**. Caddy serves the app and proxies `/api` to the API container; port 8080 is the only one exposed.
From another device on your network, use `http://<your-mac-ip>:8080`.
On start, the API applies migrations, creates the restricted `exam_app` database role, and loads demo data.

Demo accounts all use the password from `SEED_PASSWORD` (default `Password123!`):

| Email | Role |
|---|---|
| admin@exam.local | Admin |
| faculty@exam.local | Faculty |
| evaluator@exam.local | Evaluator |
| invigilator@exam.local | Invigilator |
| student@exam.local, student2@exam.local | Student |

The seed adds a published "Demo: Web Security Quiz" that is open for 7 days. Both students are enrolled.

## AI features

### 1. Question-paper upload with AI duplicate detection

Faculty upload a question paper (CSV, XLSX or JSON) from **Question bank → Upload question paper**, or straight into a draft exam from the exam's **Questions** step. Every row is validated as before, and then the **AI duplicate check** compares each question with the whole question bank and with earlier rows of the same file.

- Model: **all-MiniLM-L6-v2** sentence embeddings (Sentence-BERT, 384 dimensions), int8 ONNX, run on the API with `onnxruntime-node`. The model is vendored in `api/models/`, so nothing is downloaded and question text never leaves the server. Embeddings are cached per question (`Question.embedding`).
- Score = cosine similarity of the question text, +0.08 when both are objective with the same correct answer and overlapping options, −0.15 when the correct answers differ, −0.05 when the types differ (1.0 for identical normalised text).
- Verdicts: **Duplicate** ≥ 0.90, **Likely duplicate** ≥ 0.80, **Similar** ≥ 0.70. Each match shows the matched question and the reasons (same meaning, same options and answer, different answer, …).
- On a labelled set of 40 question pairs (`api/test/fixtures/duplicate-pairs.json`) the detector reaches precision 0.95 and recall 0.90 at the "likely duplicate" cut-off. The test suite re-checks this on every run.
- The preview highlights flagged rows (red, amber, blue). For each one the professor chooses **Import anyway**, **Skip this row**, or, when uploading into an exam, **Use the existing bank question**. The decision and the AI flags are written to the audit log.
- The same scan runs on demand for a whole exam paper (**Scan this paper for duplicates**) and for the whole bank (**Find duplicates in the bank**).
- Try it with `fixtures/ai_midterm_paper.csv`: 10 rows, 6 flagged (5 repeat seeded bank questions, 1 repeats an earlier row) and 1 invalid row.

### 2. AI gadget detection during the exam

While a student writes, **YOLOv8n** (COCO, 80 classes) runs in the student's browser with `onnxruntime-web` (WebAssembly), next to the existing face model. The model and runtime are served from the app's own origin (`/models`, `/ort`).

| Seen by the model | Logged as |
|---|---|
| `cell phone` (tall, thin box) or a confident `remote` | Mobile phone |
| `cell phone` with a large, squarer box (area ≥ 8 % of the frame, aspect ≥ 0.68) | Tablet / iPad |
| `laptop` | Laptop |
| `tv` | Second screen |

- A device must be seen in 2 of the last 4 analysed frames (about every 1.5 s) before it is logged, then that device is quiet for 15 s.
- Each sighting is logged as `GADGET_DETECTED` (5 points) with the device, the model label and confidence, the box, and an **annotated camera frame** (640 px JPEG with the device boxed, labelled and time-stamped).
- The student sees a warning. Proctors get an alert on the live proctoring page, and the live feed shows the photo.
- **Gadget evidence** (admin, invigilator) lists every sighting with the photo, student, exam, time and incident status, filterable by exam and device. Sightings also appear in the attempt timeline and the incident review.
- The system check before the exam also refuses to start while a phone, tablet, laptop or second screen is visible.
- As before, detections are advisory: two sightings reach the incident threshold (10), and only a reviewer's recorded decision leads to any action.

## Local development

You need Node 20+ and a local Postgres.

```bash
# API
cd api
npm install
echo 'DATABASE_URL=postgresql://USER:PASS@localhost:5432/exam' > .env
npx prisma generate
npx prisma migrate deploy
APP_DB_PASSWORD=dev npx tsx prisma/setup-db.ts
npm run db:seed
npm run dev                 # http://localhost:4000

# Web (second terminal)
cd web
npm install
npm run dev                 # http://localhost:5173 (proxies /api to :4000)
```

### Changing the schema

Edit `api/prisma/schema.prisma`, then run:

```bash
npx prisma migrate dev --name <change>   # needs a dev database
npx prisma generate
```

## Tests

```bash
cd api
TEST_DATABASE_URL=postgresql://USER:PASS@localhost:5432/exam_test npm test   # 110 tests
npm run test:coverage                                                         # ~91 % statements

cd ../web && npm test                                                         # detection rules, gadget rules, YOLO decoding
```

The test database user needs `CREATEROLE`, because the suite creates the restricted `exam_app` role to prove audit rows can't be changed. The suite covers test cases TC-01 to TC-24 from the report, an authorisation matrix covering every role against the main endpoints, the AI duplicate detector (tokenizer parity with Hugging Face, calibration precision/recall, import review decisions, exam and bank scans) and gadget events (validation, scoring, evidence log access).

### End-to-end tests and role recordings (Playwright)

`e2e/` drives the running app in Chrome through the whole journey, one role at a time: faculty upload a paper and act on the AI duplicate flags, then build and publish the exam. The student passes the system check and writes it while the invigilator watches live, and the AI spots a phone. The invigilator reviews the evidence and records a decision, the evaluator marks, the admin approves results and checks the audit log, and the student reads the result. A second spec checks navigation, route guards and the new endpoints for every role.

The student's camera is a test double that draws a (non-real) student, with and without a phone (`e2e/fixtures/camera/`). The real face model and YOLOv8n analyse those frames, so detection is exercised for real.

```bash
cd e2e && npm install
E2E_BASE_URL=http://localhost:8080 E2E_DATABASE_URL=postgresql://exam:PASS@localhost:5432/exam npm test
npm run record     # one MP4 per role in e2e/recordings/ (needs ffmpeg)
```

`E2E_DATABASE_URL` lets the journey close the exam window so results can be approved. Without it, the approval steps are skipped. Recorded videos: `e2e/recordings/1-faculty.mp4`, `2-student.mp4`, `3-invigilator.mp4`, `4-evaluator.mp4`, `5-admin.mp4`.

## Backups

```bash
scripts/backup.sh                          # writes backups/exam-<timestamp>.sql.gz
scripts/restore.sh backups/exam-....sql.gz # replaces current data
```

## Project layout

```
api/
  prisma/schema.prisma        data model
  prisma/migrations/          SQL migrations
  prisma/sql/app_role.sql     restricted runtime role (no UPDATE/DELETE on audit_log)
  prisma/seed.ts              demo data
  src/app.ts                  middleware order: helmet → json → session → origin check → actor → routes
  src/lib/db.ts               Prisma client + audit extension (before/after for every write)
  src/middleware/security.ts  CSRF origin check, role guard, rate limits
  src/modules/                one file per area: auth, users, questions, exams, attempts,
                              scoring (marking + results), monitoring (incidents), reports (+ audit viewer)
  models/                     vendored all-MiniLM-L6-v2 (AI duplicate detection)
  src/lib/embeddings.ts       tokenizer + ONNX sentence embeddings
  src/lib/duplicates.ts       duplicate scoring, verdicts and reasons
  test/                       Vitest + Supertest
web/
  ai-models/yolov8n.onnx      vendored gadget detector (copied to public/models by `npm run models`)
  src/proctor/gadgets.ts      YOLOv8n in the browser, gadget rules, annotated evidence frames
  src/styles/tokens.css       design tokens (primitives → semantic, light + dark)
  src/styles/base.css         component styles, semantic tokens only
  src/pages/                  one page per screen
fixtures/                     sample CSVs for import (valid, invalid, ai_midterm_paper.csv with duplicates)
e2e/                          Playwright journey across all roles, access checks, role recordings
```

## Key rules (where they live)

| Rule | Code |
|---|---|
| Deadline = min(start + duration, window end); late writes → 409 + auto-submit | `modules/attempts.ts` `touchLive` |
| Auto-submit job every 30 s | `server.ts`, `attempts.ts` `autoSubmitOverdue` |
| Candidates never receive answer keys | `attempts.ts` GET `/attempts/:id` select |
| Import: extension + MIME + content check, 5 MB, 2000 rows, preview → single transaction | `modules/questions.ts` |
| Single = exact match; multiple = all-or-nothing | `scoring.ts` `scoreObjective` |
| Suspicion score S = Σ wᵢ·nᵢ, threshold 10, advisory only | `monitoring.ts` |
| Results visible only after approval | `scoring.ts` `/results/mine` |
| Audit rows can't be updated or deleted by the app | `prisma/sql/app_role.sql` |
| Duplicate score and verdicts (0.90 / 0.80 / 0.70) | `lib/duplicates.ts` `comparePair` |
| Import decisions: import, skip, use existing bank question | `questions.ts` `/imports/:id/confirm` |
| Gadget = seen in 2 of 4 frames, 15 s per-device cooldown, 5 points | `web/src/proctor/gadgets.ts`, `monitoring.ts` |
