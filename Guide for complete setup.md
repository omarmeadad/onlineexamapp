# Secure Online Exam System: Local Test Guide by Role

Dec 8, 2026 · @Rakesh

## Overview

This guide lets you run the whole system on your own machine and test it end to end, one role at a time. It covers starting the app, the demo accounts, what each role does and where, and a full test script with expected results.

The system has five roles. Each person sees only the menu items of their role.

| Role | Main job | Home page after login |
| --- | --- | --- |
| Admin | Onboards staff and students, approves results, watches the audit log | Overview |
| Faculty (professor) | Uploads question papers, builds and publishes exams | Overview |
| Student | Passes the system check, writes the exam, reads results | My exams |
| Invigilator | Watches students live, pauses or ends attempts, reviews gadget evidence and incidents | Overview |
| Evaluator | Marks descriptive answers | Marking |

Test in this order, because each step needs the one before it:

1. Start the app and log in as Admin. Onboard a new faculty member, invigilator, evaluator and student.
2. Log in as Faculty. Upload the question paper, act on the AI duplicate flags, create the exam, enrol students and publish.
3. Log in as Invigilator in one browser and as Student in a second browser. The student writes the exam while the invigilator watches, messages, pauses and resumes the student.
4. Log in as Invigilator again. Review the gadget evidence and record an incident decision.
5. Log in as Evaluator. Mark the descriptive answers.
6. Log in as Admin. Approve and publish results, then check reports and the audit log.
7. Log in as Student. Read the result.

## Start the app locally

The quickest way is Docker: one command starts the database, the API and the web app, and the app opens at http://localhost:8080. Use option B only if you cannot run Docker.

### What you need

- Google Chrome or Microsoft Edge (camera, screen sharing and the AI models need a Chromium browser)
- A webcam and a microphone for the student tests
- A phone, a tablet or a laptop to hold up to the camera for the gadget tests
- Option A: Docker Desktop. Option B: Node.js 22 and PostgreSQL 16

### Option A: Docker (recommended)

1. Unzip `exam-test-main-ai.zip` and open a terminal in the `exam-test-main` folder.
2. Create the settings file:

```bash
cp .env.example .env
```

3. Open `.env` and change every password and the session secret. Keep `SEED_PASSWORD=Password123!` if you want the demo passwords in this guide to work.
4. Build and start everything (the first build takes several minutes):

```bash
docker compose up --build
```

5. Wait until the log shows `Seeded. Every demo account uses the password: Password123!` and the API reports it is listening.
6. Open **http://localhost:8080** in Chrome. You land on the **Sign in** page.
7. Health check (optional): http://localhost:8080/api/health should show `{"ok":true}`.

To stop: press Ctrl+C, or run `docker compose down`. To wipe all data and start fresh with only the demo data: `docker compose down -v`, then `docker compose up --build` again.

### Option B: Node and Postgres on your machine

1. Create a database, for example `exam`, owned by a user that can create roles.
2. Start the API (terminal 1):

```bash
cd api
npm install
echo 'DATABASE_URL=postgresql://USER:PASS@localhost:5432/exam' > .env
npx prisma generate
npx prisma migrate deploy
APP_DB_PASSWORD=dev npx tsx prisma/setup-db.ts
npm run db:seed
npm run dev
```

3. Start the web app (terminal 2):

```bash
cd web
npm install
npm run dev
```

4. Open **http://localhost:5173** in Chrome. The web app forwards `/api` to the API on port 4000.

### Testing with two people at once

The student and the invigilator must be signed in at the same time. Use two separate browser sessions:

- Same computer: a normal Chrome window for the invigilator and a Chrome Incognito window (or Microsoft Edge) for the student. Both use `http://localhost:8080`.
- Two computers on the same Wi-Fi: the **student stays on the computer running Docker** and uses `http://localhost:8080`, because browsers only allow the camera on `localhost` or HTTPS. The invigilator can use the second computer at `http://<your-computer-ip>:8080`, since watching needs no camera.
- Live video between student and invigilator works on the same machine or the same network only (there is no relay server).

## Demo credentials

Every demo account uses the password **Password123!** (the `SEED_PASSWORD` value in `.env`). Sign in at the app URL with the email and password, then press **Sign in**.

| Role | Name | Email | Batch |
| --- | --- | --- | --- |
| Admin | Aisha Admin | admin@exam.local |  |
| Faculty | Faris Faculty | faculty@exam.local |  |
| Invigilator | Iman Invigilator | invigilator@exam.local |  |
| Evaluator | Elias Evaluator | evaluator@exam.local |  |
| Student | Sara Student | student@exam.local | BSIT-2026-A |
| Student | Sami Student | student2@exam.local | BSIT-2026-A |
| Student | Lina Haddad | student3@exam.local | BSIT-2026-A |
| Student | Omar Khalil | student4@exam.local | BSIT-2026-B |
| Student | Noor Saleh | student5@exam.local | BSIT-2026-B |
| Student | Yousef Amin | student6@exam.local | BSIT-2026-B |

Demo data that already exists after start-up:

- 36 questions in the question bank (networking, security, databases, ML, deep learning, NLP, computer vision)
- **Demo: Web Security Quiz**, published and open for 7 days
- **Draft: Networking Midterm**, a draft exam you can practise on

Login rules to know while testing:

- 5 wrong passwords in a row lock that account for 15 minutes. An admin can unlock it by setting a new password on the account.
- More than 20 sign-in attempts from one computer within 15 minutes are refused with error 429. Wait 15 minutes, or restart the API container.
- A session ends after 30 minutes without activity.
- Signing in as the same student in a second browser during an exam is recorded as a suspicious event (second session).

## Admin: onboarding users and roles

The admin creates every account. Staff accounts are made on **Staff accounts**, students on **Students**. Nobody can sign up on their own.

### A1. Sign in as admin

1. Open http://localhost:8080.
2. Email `admin@exam.local`, password `Password123!`, press **Sign in**.
3. You land on **Overview**. The left menu shows: Overview, Exams, Question bank, Marking, Incidents, Gadget evidence, Students, Staff accounts, Audit log.

### A2. Onboard a staff member (faculty, invigilator, evaluator, admin)

1. Click **Staff accounts** in the left menu.
2. In **New staff account** fill in:
   - **Full name**, for example `Dr. Test Professor`
   - **Email**, for example `prof@test.local`
   - **Initial password**, at least 8 characters, for example `Welcome123!`
   - **Roles**: tick one or more of Admin, Faculty, Invigilator, Evaluator
3. Press **Create account**. The account appears in the list with the badge **active**.
4. Repeat for `invig@test.local` (Invigilator) and `eval@test.local` (Evaluator) if you want to test with fresh accounts.
5. To change an account: press **Edit** on its row. You can change the name and roles, set a new password (this also unlocks a locked account), and **Deactivate** or **Reactivate** it. Changing roles or deactivating signs that person out at once.

Expected: the new person can sign in with the initial password and sees only the menu of their role.

### A3. Onboard students

1. Click **Students** in the left menu. Students are grouped by batch.
2. One student: press **Add student**, fill **Full name**, **Email**, **Initial password** (8+ characters) and **Batch**. Pick an existing batch, or choose **+ New batch…** and type a name such as `BSIT-2026-C`. Press **Add student**.
3. Many students: press **Upload students CSV**. The first line must be the header `name,email` or `name,email,batch`, then one student per line, for example:

```csv
name,email,batch
Asha Test,asha@test.local,BSIT-2026-C
Ravi Test,ravi@test.local,BSIT-2026-C
```

4. Choose the file, pick a **Batch for these students** (used when a row has no batch), enter one **Initial password for all**, and press **Upload**. The result shows how many were added and which rows were skipped.
5. Each student row has **Edit** (name, batch, reset password) and **Deactivate** / **Reactivate**. A batch header has **Rename** to rename the whole batch.

### A4. Who can do what

The server checks every request against this matrix, not only the menu.

| Feature | Admin | Faculty | Invigilator | Evaluator | Student |
| --- | --- | --- | --- | --- | --- |
| Create staff and student accounts, roles, batches | Yes | No | No | No | No |
| Upload question papers, AI duplicate check, edit questions | Yes | Yes | No | No | No |
| Create, edit and publish exams | No | Yes (own exams) | No | No | No |
| Enrol students in an exam | Yes | Yes | No | No | No |
| Live proctoring: watch, message, pause, end, reopen | Yes | No | Yes | No | No |
| Gadget evidence and incident review | Yes | No | Yes | No | No |
| Mark descriptive answers | Yes | No | No | Yes | No |
| Approve and publish results | Yes | No | No | No | No |
| Reports | Yes | Yes | No | No | No |
| Audit log | Yes | No | No | No | No |
| Take exams, see own published results | No | No | No | No | Yes |

## Faculty: build and publish an exam

The professor creates the exam, uploads the question paper into it, acts on the AI duplicate flags, enrols students and publishes. An exam moves through Draft, Scheduled, Live, Marking and Results out.

### F1. Sign in and create the exam

1. Sign in as `faculty@exam.local` / `Password123!` (or the faculty account you created).
2. Click **Exams**, then **New exam**.
3. Fill in:
   - **Title**, for example `Local Test Midterm`
   - **Opens**: a time a few minutes in the past, so students can start now
   - **Closes**: about 1 hour from now (results can only be approved after this time)
   - **Time per student (minutes)**: for example `20`. It must fit inside Opens to Closes.
4. Press **Create and continue**. The exam page opens with a 4-step **Setup** checklist: Details, Questions, Students, Publish.

Tip: for a quick full test, set **Closes** to 25 to 30 minutes from now. Then you do not wait long before approving results.

### F2. Upload the question paper (with AI duplicate check)

1. In step **2 Questions**, press **Choose**, then **Upload question paper**. The upload page opens with your exam already chosen in **Add the questions to**.
2. Optional: press **Download CSV template** to see the columns: `code, type (SINGLE, MULTIPLE or DESCRIPTIVE), text, marks, topic, category, option_a to option_f, correct (e.g. B or A;C), model_answer, tags`.
3. In **Question paper file** choose `fixtures/ai_midterm_paper.csv` from the project folder.
4. Press **Upload and check**. Nothing is saved yet.

Expected result for `ai_midterm_paper.csv`:

| Card | Value |
| --- | --- |
| Rows in file | 10 |
| Valid rows | 9 |
| Rows with errors (skipped) | 1 (MID-10: correct answer refers to a missing option) |
| AI-flagged duplicates | 6 |

In the **Preview** table, flagged rows are coloured. Red means **Duplicate**, amber **Likely duplicate**, blue **Similar**, and a green **unique** badge means no match. Each flagged row shows the matching question, where it is (question bank or earlier in this file), the similarity score and the reasons.

| Row | What the AI finds | Default decision |
| --- | --- | --- |
| MID-01 | Duplicate of bank question NET-001 (HTTPS port) | Use the existing bank question |
| MID-02 | Likely duplicate of SEC-001 (HttpOnly cookie) | Import anyway |
| MID-03 | Likely duplicate of DL-003 (dropout) | Import anyway |
| MID-05 | Duplicate of ML-008 (ensemble methods) | Use the existing bank question |
| MID-07 | Duplicate of NET-001 and of MID-01 earlier in the file | Use the existing bank question |
| MID-09 | Likely duplicate of ML-014 (bias-variance) | Import anyway |
| MID-04, MID-06, MID-08 | unique | Imported |

5. Review each flagged row and pick a decision in its drop-down: **Import anyway**, **Skip this row**, or **Use the existing bank question**. For the test, set MID-02 to **Use the existing bank question** and MID-07 to **Skip this row**.
6. The button now reads **Import 5 question(s), reuse 3, skip 1 into Local Test Midterm**. Press it.
7. Expected: a green message "Imported 5 question(s), skipped 1 duplicate(s), reused 3 existing bank question(s). 8 question(s) are now on the paper".

### F3. Check the paper and the bank

1. Click the exam name in the green message to go back. Step 2 now shows **8 questions · 23 marks · 2 need manual marking**.
2. Press **Choose** on step 2, then **Scan this paper for duplicates**. Expected: "No duplicate questions found in this paper." Press **Close**.
3. Optional: click **Question bank**, then **Find duplicates in the bank**. Expected: pairs such as DL-003 and MID-03 listed as likely duplicates.

### F4. Enrol students

1. On step **3 Students**, press **Choose**.
2. Tick the batch **BSIT-2026-A** (ticks Sara, Sami and Lina), or tick single students. You can also upload a CSV of emails.
3. Press **Save students**. Expected: step 3 shows **3 enrolled**.

### F5. Publish

1. On step **4 Publish**, press **Publish exam**.
2. Expected: the message "Exam published. Students will see it when it opens." The questions are now locked. Editing a locked question creates a new version, so a published paper never changes.

## Student: appear for the exam

The student must pass a 4-part system check, then writes the exam in fullscreen with camera, microphone and screen sharing on. Every restricted action shows a warning and is recorded for the proctor.

Use a second browser session (Incognito or Edge) so the invigilator can stay signed in at the same time. Start the invigilator's live view first (section I1) if you want to watch the student arrive.

### S1. Sign in and open the exam

1. Open http://localhost:8080 in the Incognito window.
2. Sign in as `student@exam.local` / `Password123!` (Sara Student).
3. **My exams** shows sections In progress, Available now, Upcoming and Completed. Find **Local Test Midterm** under **Available now** and press **Start**.

### S2. System check

All four checks must turn green before **Start exam** is enabled.

1. **Camera**: press **Allow camera & microphone**, then allow both in Chrome's prompt.
2. **Microphone**: say a few words. Expected: "We can hear you".
3. **Face**: sit in front of the camera with good light and no device in view. The AI models load the first time (a few seconds). Expected: "One face detected, no phone, tablet or laptop visible".
   - Test: hold your phone up. Expected: red "Mobile phone visible. Put it away". Put it down and the check turns green again.
4. **Screen sharing**: press **Share entire screen** and pick **Entire screen** in Chrome's dialog. Picking a window or a tab is refused.
5. Tick **I understand and agree to be proctored.** and press **Start exam**. The exam opens in fullscreen and the timer starts.

### S3. Write the exam

1. Answer the questions. Answers save automatically. The top bar shows "All changes saved" and the time left.
2. Use the numbered navigator on the right to jump between questions. Your camera preview shows there too.
3. Reload the page once (F5). Expected: you return to the same attempt with your answers kept, after turning the devices back on. A "page reloaded" warning is recorded.

### S4. Trigger unusual activity (each one is logged)

| What you do | Warning the student sees | Recorded as | Points |
| --- | --- | --- | --- |
| Hold a phone in front of the camera for about 3 seconds | "Mobile phone detected by the camera. Put it away, this has been recorded with a photo." | Gadget detected (with photo) | 5 |
| Hold up a tablet or iPad, or point the camera at a laptop or monitor | Same, with Tablet / iPad, Laptop or Second screen | Gadget detected (with photo) | 5 |
| Leave the camera view for 3 seconds | "Your face isn't visible to the camera." | No face (with photo) | 3 |
| Let a second person into view for 2 seconds | "More than one person is visible." | Multiple faces (with photo) | 3 |
| Turn your head away for 3 seconds | "Please keep your eyes on the screen." | Looking away | 1 |
| Talk continuously for 3 seconds | "Talking was detected." | Talking | 1 |
| Press Alt+Tab or switch tabs | "You left the exam window." | Tab switch | 3 |
| Press Esc to leave fullscreen | Questions hidden until you return to fullscreen | Fullscreen exit | 2 |
| Ctrl+C or Ctrl+V | Copying or pasting is not allowed | Copy / Paste | 2 |
| Right-click | Right-click is disabled | Right-click | 1 |
| Stop screen sharing, or turn off the camera or microphone | Questions hidden until it is back on | Screen share stopped, Camera off, Mic off | 3 |

The header shows a warning counter. When an attempt reaches **10 points** an incident opens for the invigilator. Nothing happens to the student automatically. The same gadget is counted again only after 15 seconds, so keeping a phone in view for about 20 seconds gives two sightings (10 points).

### S5. Paused, ended or reopened by the proctor

- **Paused**: the screen shows "Paused by the proctor", the questions are hidden and the timer is frozen. When the proctor unblocks, the questions return with the message "The proctor resumed your exam." and the same time left.
- **Message**: a notice from the proctor appears at the bottom of the screen.
- **Ended**: the exam closes with "Your exam was ended by the proctor. Your answers so far have been submitted."
- **Reopened**: the exam appears under **In progress** again with **Resume**. The student goes through the system check again.

### S6. Submit and see the result

1. Press **Finish and submit**, then **Submit exam**. Expected: "Exam finished. Your answers have been submitted."
2. After the admin publishes results (section A5), open **My results**. Press the exam row to see each question's mark and the evaluator's comments. Results are never visible before approval.

## Invigilator: watch live, pause and review

The invigilator watches every writing student's screen and camera, gets an alert with a photo when the AI sees a gadget, can message, pause, resume, end or reopen an attempt, and records a decision on each incident. Every one of these actions is written to the audit log.

### I1. Open live proctoring

1. In the normal Chrome window, sign in as `invigilator@exam.local` / `Password123!`.
2. **Overview** lists live exams. Next to **Local Test Midterm** press **Open live proctoring**. (Or open the exam from the list and press the same button.)
3. The page shows a count line (writing, connected, finished, not started), a **Writing now** grid of tiles and a **Live flags** list.
4. When the student starts, a tile appears with the student's **screen** and their **camera** in the corner, their flag points and their answered count.
5. Press **Mic off** on a tile to listen to that student's microphone. Press it again to mute.

### I2. React to a gadget alert

1. Ask the student to hold a phone in front of the camera.
2. Expected within a few seconds:
   - A red alert at the bottom: "Sara Student: Mobile phone detected (NN% sure). A photo was saved as evidence."
   - A new line in **Live flags** with a red badge and a thumbnail of the camera photo, with the phone boxed and labelled. Click the thumbnail to open it full size.
   - The tile's points go up by 5.

### I3. Message, pause and resume a student

1. Click the student's tile. A panel opens with the large screen view, camera, connection status, flag points and that student's flag history.
2. **Send a message**: type in **Message to the student**, for example "Please put your phone away", and press **Send message**. The student sees it at once.
3. **Pause**: press **Block (pause)**. Optionally type a note first, it is shown to the student. Expected: the student's questions are hidden with "Paused by the proctor", the timer stops, and saving answers is refused while paused.
4. **Resume**: press **Unblock (resume)**. Expected: the student continues with the same time left that they had when paused.

### I4. End or reopen an attempt

1. **End now**: in the panel press **End exam**, then confirm with **Yes, end exam**. The student's answers so far are submitted and the attempt moves to **Finished** with "Ended by proctor".
2. **Reopen**: click a finished attempt under **Finished**. Enter **Extra minutes** if you want to give more time and press **Reopen exam**. The student resumes with the time they had left plus the extra minutes, and must pass the system check again. Warnings and points carry over.

### I5. Review gadget evidence

1. Click **Gadget evidence** in the left menu (also linked from the live proctoring page).
2. The top cards count sightings per device: Mobile phone, Tablet / iPad, Laptop, Second screen. Click a card to filter by that device.
3. Use **Exam** and **Device** to filter. Each card shows the annotated camera photo, device, confidence, student, batch, exam, time and incident status.
4. Press **Open attempt** to see the full attempt timeline, or **Review** to go to the incident.

### I6. Decide an incident

1. Click **Incidents** in the left menu. An incident exists for every attempt that reached 10 points.
2. Press **Review** on the row. The panel shows the points per signal, the weights, and the event timeline with photos.
3. Choose an **Outcome**: No action, Warning, or Escalate for academic review.
4. Write a **Note** (required), for example "Phone visible twice in camera photos. Student warned." and press **Record decision**.
5. Expected: the row's decision badge shows the outcome. The student's marks are never changed by an incident. Any follow-up is done by staff.

## Evaluator: mark descriptive answers

Objective questions are scored automatically when the attempt ends. The evaluator marks only descriptive answers, and sees an attempt number instead of the student's name, so marking stays blind.

1. Sign in as `evaluator@exam.local` / `Password123!`. You land on **Marking**.
2. **Local Test Midterm** appears once a student has submitted, with "2 answer(s) left to mark" and a progress bar. Click it.
3. One tab per descriptive question (MID-08, MID-09). Each tab shows the question, the **Model answer**, and every attempt's answer.
4. For each answer enter **Mark (0 to 5)** (half marks allowed) and an optional **Comment for the student**, then press **Save mark**. The button turns into **Update** for later changes.
5. Switch to the next tab and repeat.
6. Expected: "Everything is marked. An administrator can now approve and publish results from the exam page."

Marks can be changed until the admin publishes the results. After that they are locked.

## Admin: approve results, reports and audit

Results reach students only after the admin approves them, and approval is possible only after the exam window has closed and every descriptive answer is marked.

### A5. Approve and publish results

1. Wait until the exam's **Closes** time has passed. The exam then shows the phase **Marking**.
2. Sign in as `admin@exam.local` / `Password123!`. **Overview** shows "Ready to approve" for the exam. Press **Review and approve** (or open the exam and the **Submissions** tab).
3. Check each student's score (shown as marks out of the maximum, with a percentage) and activity points. Click a student to see every answer against the key, the marks, and the activity timeline with photos.
4. Press **Approve and publish**. Expected: "Results published to students." and the phase changes to **Results out**.

### A6. Reports

1. On the exam page open the **Report** tab.
2. It shows submissions, average, highest and lowest score, and a table **By question** or **By topic**.
3. Press **Download scores (CSV)** or **Download this table (CSV)** to export.

### A7. Gadget evidence and incidents

The admin has the same **Gadget evidence** and **Incidents** pages as the invigilator (sections I5 and I6), and can record incident decisions too.

### A8. Audit log

1. Click **Audit log**. Every create, change, publish, mark, approval and proctor action is listed with time, actor, action and entity. Rows cannot be edited or deleted, even by the app itself.
2. Filter **Action** by `import_confirm` and press **Details** on the row. It shows which rows the AI flagged (`aiFlagged`), which were skipped (`skippedAsDuplicate`) and which bank questions were reused (`usedExisting`).
3. Try other actions such as `block`, `unblock`, `terminate_note`, `reopen`, `proctor_message`, `set_enrolment`, `approve_results`, `login` and the user changes you made in A2 and A3.

Note: to let the student read the result after A5, follow section S6.

## Full end-to-end test script

Run these 24 steps in order on a fresh database (`docker compose down -v`, then `docker compose up --build`). It takes about 45 minutes, most of it waiting for the exam window to close. Tick each step as you pass it.

### Setup and onboarding (Admin)

- [ ] 1\. Open http://localhost:8080. Expected: Sign in page.
- [ ] 2\. Sign in with a wrong password for `admin@exam.local`. Expected: an error, no access.
- [ ] 3\. Sign in as admin. Expected: Overview with the full admin menu.
- [ ] 4\. Staff accounts: create `prof@test.local` with role Faculty, password `Welcome123!`. Expected: listed as active.
- [ ] 5\. Staff accounts: create `invig@test.local` (Invigilator) and `eval@test.local` (Evaluator).
- [ ] 6\. Students: add `asha@test.local` in new batch `BSIT-2026-C`. Sign out.

### Build the exam (Faculty)

- [ ] 7\. Sign in as `prof@test.local`. Expected: menu shows Overview, Exams, Question bank only.
- [ ] 8\. Create exam `Local Test Midterm`, opens 2 minutes ago, closes 30 minutes from now, 20 minutes per student.
- [ ] 9\. Upload `fixtures/ai_midterm_paper.csv` into it. Expected: 9 valid, 1 error, 6 AI-flagged duplicates, coloured rows with reasons.
- [ ] 10\. Set MID-02 to use the existing bank question and MID-07 to skip, then import. Expected: 8 questions on the paper.
- [ ] 11\. Scan this paper for duplicates. Expected: none found.
- [ ] 12\. Enrol batch BSIT-2026-C (Asha) and Sara Student. Publish. Sign out.

### Conduct and appear for the exam (Invigilator + Student, two windows)

- [ ] 13\. Window 1: sign in as `invig@test.local`, open live proctoring for the exam.
- [ ] 14\. Window 2 (Incognito): sign in as `asha@test.local` with the initial password, press Start, pass all four system checks, start the exam. Expected: Asha's tile shows her screen and camera in window 1.
- [ ] 15\. Student answers 3 questions. Expected: "All changes saved".
- [ ] 16\. Student holds a phone in front of the camera for about 20 seconds. Expected: warning for the student, red alert and photo for the invigilator, two sightings, tile at 10 points.
- [ ] 17\. Student presses Alt+Tab and back. Expected: "You left the exam window" and a tab switch flag.
- [ ] 18\. Invigilator opens Asha's tile, sends "Please put your phone away", then presses Block (pause). Expected: student sees the message, then "Paused by the proctor" with the timer stopped.
- [ ] 19\. Wait 1 minute, press Unblock (resume). Expected: same time left as before the pause.
- [ ] 20\. Student answers everything, including both descriptive questions, and submits. Expected: "Exam finished" and the attempt under Finished.

### Review, marking and results

- [ ] 21\. Invigilator: Gadget evidence shows the phone photos for Asha. Incidents: record Warning with a note.
- [ ] 22\. Sign in as `eval@test.local`: mark both descriptive answers. Expected: "Everything is marked".
- [ ] 23\. After the exam closes, sign in as admin: Approve and publish. Check the Report tab and the `import_confirm`, `block` and `unblock` rows in the Audit log.
- [ ] 24\. Sign in as Asha: My results shows the score, each question's mark and the evaluator's comments.

### Negative checks

- [ ] Signed in as a student, open http://localhost:8080/questions. Expected: sent back to My exams.
- [ ] Signed in as faculty, open http://localhost:8080/evidence. Expected: sent back to the home page.
- [ ] Signed in as an evaluator, the menu shows only Marking.
- [ ] Before approval, the student's My results does not show the exam.
- [ ] Upload a file renamed to `.csv` that is not text, or a `.pdf`. Expected: refused with a clear message.

## Troubleshooting and automated tests

| Problem | Cause | Fix |
| --- | --- | --- |
| Page does not load at http://localhost:8080 | Containers still building or starting | Wait for the seed message in the terminal. Check `docker compose ps` |
| "Request failed (429)" on sign-in | More than 20 sign-ins in 15 minutes from this computer | Wait 15 minutes, or `docker compose restart api` |
| Account locked | 5 wrong passwords | Wait 15 minutes, or admin sets a new password in Edit |
| Camera or screen share is refused | Not on `localhost` or HTTPS, or Chrome permission denied | Use `http://localhost:8080` for the student. Allow camera, microphone and screen in the address-bar icon |
| Face check stays on "Looking for your face" | Dark room or face too small | Add light in front of you, sit closer |
| Phone not detected | Phone too far, edge-on, or mostly covered | Hold it upright, screen towards the camera, about 40 to 60 cm away, for 3 seconds |
| Upload shows "code already exists in the question bank" | The same file was imported before | Expected on a second run. Change the codes, or reset with `docker compose down -v` |
| Invigilator tile shows no video | Student and invigilator on different networks, or a blocked connection | Use the same machine or Wi-Fi. Press **Reconnect video** in the student panel |
| No mic sound on the invigilator side | Browser blocked audio | Click the mic button again |
| Approve and publish is missing | Exam window not closed yet, or answers still unmarked | Wait for **Closes**, finish marking |

### Automated tests (optional)

The same flows are covered by automated tests in the project:

```bash
# API tests (needs a test database)
cd api
TEST_DATABASE_URL=postgresql://USER:PASS@localhost:5432/exam_test npm test

# Web unit tests
cd ../web && npm test

# End-to-end tests in Chrome against the running app
cd ../e2e && npm install
E2E_BASE_URL=http://localhost:8080 E2E_DATABASE_URL=postgresql://exam:PASS@localhost:5432/exam npm test

# Re-record one video per role into e2e/recordings
npm run record
```

`E2E_DATABASE_URL` lets the end-to-end test close the exam window early so it can approve results. With Docker, the database port is not published by default, so add `ports: ["5432:5432"]` under the `db` service first, or run without it and the approval steps are skipped.
