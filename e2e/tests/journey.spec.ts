/**
 * Full system journey, one role at a time, in the order the work happens:
 *
 *   1. Faculty     uploads a question paper; the AI duplicate check highlights repeats; builds and publishes the exam
 *   2. Student     passes the system check and writes the exam; Invigilator watches live and the AI spots a phone
 *   3. Invigilator reviews the gadget evidence and records an incident decision
 *   4. Evaluator   marks the descriptive answers
 *   5. Admin       approves and publishes results, checks reports, evidence and the audit log
 *   6. Student     reads the published result
 *
 * With RECORD=1 every role's browser is recorded (see support.ts, scripts/join-recordings.mjs).
 */
import { expect, test, type Browser } from "@playwright/test"
import pg from "pg"
import { actor, caption, fixture, launch, linger, localInput, login, RECORD } from "./support"

test.describe.configure({ mode: "serial" })

const TITLE = `AI Midterm: Web, Security and ML ${new Date().toISOString().slice(11, 16)}`
let browser: Browser
let examId = ""
let attemptId = ""

test.beforeAll(async () => {
  browser = await launch()
})
test.afterAll(async () => {
  await browser?.close()
})

test("1. Faculty uploads a question paper, reviews AI-flagged duplicates, then builds and publishes the exam", async () => {
  const f = await actor(browser, "faculty", "build-exam")
  const p = f.page
  const R = "Faculty"
  await login(p, "faculty")
  await caption(p, R, "Signed in as the professor. Start a new exam.")

  await p.getByRole("link", { name: "Exams", exact: true }).click()
  await p.getByRole("button", { name: "New exam" }).click()
  const now = new Date()
  await p.getByLabel("Title").fill(TITLE)
  await p.getByRole("textbox", { name: /^Opens/ }).fill(localInput(new Date(now.getTime() - 2 * 60_000)))
  await p.getByRole("textbox", { name: /^Closes/ }).fill(localInput(new Date(now.getTime() + 90 * 60_000)))
  await p.getByRole("spinbutton", { name: /^Time per student/ }).fill("30")
  await linger(p, 800)
  await p.getByRole("button", { name: "Create and continue" }).click()
  await expect(p).toHaveURL(/\/exams\/[0-9a-f-]{36}/)
  examId = p.url().split("/exams/")[1].split(/[?#]/)[0]

  await caption(p, R, "Step 2: questions. Upload the question paper file straight into this exam.")
  await p.getByRole("link", { name: "Upload question paper" }).click()
  await expect(p.getByRole("heading", { name: "Upload question paper" })).toBeVisible()
  await expect(p.getByLabel("Target exam")).toHaveValue(examId)
  await p.getByLabel("Question paper file").setInputFiles(fixture("ai_midterm_paper.csv"))
  await caption(p, R, "The paper has 10 questions. Some repeat questions already in the bank, one repeats itself, one row is broken.")
  await p.getByRole("button", { name: "Upload and check" }).click()

  // ---- AI duplicate check results ----
  await expect(p.locator(".ai-banner")).toContainText("AI duplicate check")
  const stat = (label: string) => p.locator(".stat").filter({ hasText: label }).locator(".stat-value")
  await expect(stat("Valid rows")).toHaveText("9")
  await expect(stat("Rows with errors")).toHaveText("1")
  await expect(stat("AI-flagged duplicates")).toHaveText("6")
  await expect(p.getByRole("table").first()).toContainText("MID-10")
  await expect(p.getByRole("table").first()).toContainText("correct answer refers to a missing option")

  const row = (code: string) => p.getByTestId(`row-${code}`)
  await expect(row("MID-01")).toContainText("Duplicate")
  await expect(row("MID-01")).toContainText("NET-001")
  await expect(row("MID-01")).toContainText("Same options and same correct answer")
  await expect(row("MID-07")).toContainText("earlier in this file")
  await expect(row("MID-05")).toContainText("ML-008")
  await expect(row("MID-02")).toContainText("Likely duplicate")
  await expect(row("MID-04")).toContainText("unique")
  await expect(row("MID-06")).toContainText("unique")
  await row("MID-01").scrollIntoViewIfNeeded()
  await caption(p, R, "The AI highlights each repeated question in red/amber, shows the match it found and why.", 3500)

  // Reviewer decisions: duplicates of bank questions default to "use the existing bank question".
  await expect(p.getByLabel("Decision for MID-01")).toHaveValue("USE_EXISTING")
  await expect(p.getByLabel("Decision for MID-05")).toHaveValue("USE_EXISTING")
  await row("MID-02").scrollIntoViewIfNeeded()
  await caption(p, R, "MID-02 is the same cookie question as SEC-001 in the bank: reuse the bank question.")
  await p.getByLabel("Decision for MID-02").selectOption("USE_EXISTING")
  await row("MID-07").scrollIntoViewIfNeeded()
  await caption(p, R, "MID-07 repeats MID-01 in the same file: skip it.")
  await p.getByLabel("Decision for MID-07").selectOption("SKIP")
  await linger(p)
  const confirm = p.getByRole("button", { name: /^Import \d+ question/ })
  await confirm.scrollIntoViewIfNeeded()
  await expect(confirm).toContainText("Import 5 question(s), reuse 3, skip 1")
  await confirm.click()
  await expect(p.locator(".alert-success")).toContainText("Imported 5 question(s), skipped 1 duplicate(s), reused 3 existing bank question(s)")
  await expect(p.locator(".alert-success")).toContainText("8 question(s) are now on the paper")
  await caption(p, R, "5 new questions saved, 3 bank questions reused, 1 duplicate skipped: 8 unique questions on the paper.", 2500)

  // ---- Back on the exam: paper scan, students, publish ----
  await p.locator(".alert-success").getByRole("link", { name: TITLE }).click()
  await expect(p.getByText(/8 questions · /).first()).toBeVisible()
  const questionsStep = p.locator(".card").filter({ has: p.getByRole("heading", { name: "Questions", exact: true }) })
  await questionsStep.getByRole("button", { name: "Choose" }).click()
  await p.getByRole("button", { name: "Scan this paper for duplicates" }).scrollIntoViewIfNeeded()
  await caption(p, R, "Run the AI scan on the final paper to confirm no question is asked twice.")
  await p.getByRole("button", { name: "Scan this paper for duplicates" }).click()
  await expect(p.getByText("No duplicate questions found in this paper.")).toBeVisible()
  await linger(p)
  await questionsStep.getByRole("button", { name: "Close" }).click()

  const studentsStep = p.locator(".card").filter({ has: p.getByRole("heading", { name: "Students", exact: true }) })
  await caption(p, R, "Step 3: enrol batch BSIT-2026-A.")
  await studentsStep.getByRole("button", { name: "Choose" }).click()
  await p.getByLabel("Select batch BSIT-2026-A").check()
  await linger(p, 800)
  await p.getByRole("button", { name: "Save students" }).click()
  await expect(p.getByText("3 enrolled")).toBeVisible()

  await caption(p, R, "Step 4: publish. The questions are locked and the exam goes live for the students.")
  await p.getByRole("button", { name: "Publish exam" }).click()
  await expect(p.getByText("Exam published")).toBeVisible()
  await linger(p)

  // ---- Bank-wide scan ----
  await p.getByRole("link", { name: "Question bank" }).click()
  await caption(p, R, "The question bank has its own AI scan across every stored question.")
  await p.getByRole("button", { name: "Find duplicates in the bank" }).click()
  await expect(p.getByLabel("Possible duplicates")).toBeVisible()
  await expect(p.getByLabel("Possible duplicates")).toContainText("MID-03")
  await caption(p, R, "MID-03 (imported anyway) is flagged against DL-003, so the professor can tidy the bank later.", 3000)
  await f.done()
})

test("2. Student writes the exam under AI proctoring while the invigilator watches live", async () => {
  test.skip(!examId, "needs the exam from step 1")
  const inv = await actor(browser, "invigilator", "live-proctoring")
  // Separate process, like a separate computer. Headed when recording under a display, because
  // a headless page that is screen-shared and fullscreen at once records at a reduced size.
  const studentBrowser = await launch({ headed: RECORD })
  const stu = await actor(studentBrowser, "student", "write-exam", { camera: true })
  const ip = inv.page
  const sp = stu.page

  await login(ip, "invigilator")
  await caption(ip, "Invigilator", "Open the live proctoring view for the exam.")
  await ip.goto(`/exams/${examId}`)
  await ip.getByRole("link", { name: "Open live proctoring" }).first().click()
  await expect(ip.getByRole("heading", { name: "Live proctoring" })).toBeVisible()

  await login(sp, "student")
  await caption(sp, "Student", "The new exam is available now.")
  const card = sp.locator(".list-item").filter({ hasText: TITLE })
  await card.getByRole("link", { name: "Start" }).click()

  // ---- System check ----
  await caption(sp, "Student", "System check: camera, microphone, AI face and gadget check, screen share.")
  await sp.getByRole("button", { name: "Allow camera & microphone" }).click()
  await expect(sp.getByText("We can hear you")).toBeVisible({ timeout: 30_000 })
  await expect(sp.getByText("One face detected, no phone, tablet or laptop visible")).toBeVisible({ timeout: 60_000 })
  await sp.getByRole("button", { name: "Share entire screen" }).click()
  await expect(sp.getByText("Entire screen is shared")).toBeVisible()
  await sp.getByLabel("I understand and agree to be proctored.").check()
  await linger(sp)
  await sp.getByRole("button", { name: "Start exam" }).click()
  await expect(sp.getByRole("heading", { name: "Question 1" })).toBeVisible()
  attemptId = sp.url().split("/attempt/")[1]
  const gate = sp.getByRole("button", { name: "Enter fullscreen and continue" })
  if (await gate.isVisible().catch(() => false)) await gate.click()

  // ---- Invigilator sees the student ----
  await expect(ip.locator(".tile").filter({ hasText: "Sara Student" })).toBeVisible({ timeout: 30_000 })
  await caption(ip, "Invigilator", "Sara is writing. Her screen and camera stream live to this page.")

  // ---- Student answers ----
  const answer = async (n: number, option: string) => {
    const q = sp.locator(`#question-${n}`)
    await q.scrollIntoViewIfNeeded()
    await q.locator("label.option").filter({ hasText: option }).click()
  }
  const texts = await sp.locator(".question-text").allTextContents()
  const pick: Record<string, string> = {
    "Which port does HTTPS use by default?": "443",
    "Which cookie attribute stops JavaScript from reading a cookie?": "HttpOnly",
    "What is the purpose of dropout when training a neural network?": "Randomly zeroes some activations",
    "Which HTTP method is safe and used to retrieve a resource?": "GET",
    "In public-key cryptography, which key verifies a digital signature?": "The signer's public key",
  }
  await caption(sp, "Student", "Answering the questions. Answers save automatically.")
  for (const [i, text] of texts.entries()) if (pick[text]) await answer(i + 1, pick[text])

  // ---- A phone appears on camera: the AI flags it ----
  await caption(sp, "Student", "Now the student picks up a phone in front of the camera…")
  await sp.evaluate(() => ((window as unknown as { __scene: string }).__scene = "phone"))
  await expect(sp.locator(".toast").filter({ hasText: "Mobile phone detected by the camera" })).toBeVisible({ timeout: 30_000 })
  await caption(sp, "Student", "YOLOv8n spotted the phone on the device. A warning appears and a photo is saved as evidence.", 2500)
  await expect(ip.locator(".toast").filter({ hasText: "Sara Student: 📱 Mobile phone detected" })).toBeVisible({ timeout: 20_000 })
  await expect(ip.locator(".feed img.evidence-thumb").first()).toBeVisible()
  await caption(ip, "Invigilator", "The invigilator gets an alert, and the live feed shows the annotated camera photo.", 3000)

  // Keeping the phone out past the 15 s cooldown gives a second sighting (5 + 5 = incident threshold 10).
  await expect(ip.locator(".feed .badge-danger").filter({ hasText: "Mobile phone detected" })).toHaveCount(2, { timeout: 45_000 })
  await expect(sp.locator(".warning-count")).toContainText("warnings")
  await sp.evaluate(() => ((window as unknown as { __scene: string }).__scene = "face"))
  await caption(sp, "Student", "The phone was seen again 15 s later, so it counts twice. The phone is put away.")

  // ---- Invigilator messages the student ----
  await ip.getByRole("button", { name: "Open Sara Student" }).click()
  await caption(ip, "Invigilator", "Open Sara's panel and send her a message.")
  await ip.getByPlaceholder("e.g. Please remove the phone from your desk").fill("Please put your phone away. This sighting has been recorded.")
  await ip.getByRole("button", { name: "Send message" }).click()
  await expect(sp.locator(".toast").filter({ hasText: "Message from the proctor" })).toBeVisible({ timeout: 20_000 })
  await caption(sp, "Student", "The proctor's message reaches the student instantly.")

  // ---- Descriptive answers and submit ----
  for (const [i, text] of texts.entries()) {
    if (text.startsWith("Explain the difference between symmetric")) {
      await sp.locator(`#question-${i + 1} textarea`).scrollIntoViewIfNeeded()
      await sp.locator(`#question-${i + 1} textarea`).fill("Symmetric encryption uses one shared secret key for both directions, for example AES. Asymmetric encryption uses a public and private key pair, for example RSA.")
    }
    if (text.startsWith("Describe the bias-variance trade-off")) {
      await sp.locator(`#question-${i + 1} textarea`).scrollIntoViewIfNeeded()
      await sp.locator(`#question-${i + 1} textarea`).fill("Simple models have high bias and underfit; complex models have high variance and overfit. Bagging, like a random forest, reduces variance.")
    }
    if (text.startsWith("Which of these are ensemble methods")) {
      for (const o of ["Random forest", "Gradient boosting", "Bagging"]) await sp.locator(`#question-${i + 1} label.option`).filter({ hasText: o }).click()
    }
  }
  await expect(sp.getByRole("status").filter({ hasText: /All changes saved|8\/8 answered/ })).toBeVisible({ timeout: 20_000 })
  await caption(sp, "Student", "All 8 answered. Finish and submit.")
  await sp.getByRole("button", { name: "Finish and submit" }).click()
  await sp.getByRole("button", { name: "Submit exam" }).click()
  await expect(sp.getByText("Your answers have been submitted.")).toBeVisible()
  await linger(sp, 2500)

  await expect(ip.getByRole("heading", { name: "Finished" })).toBeVisible({ timeout: 20_000 })
  await caption(ip, "Invigilator", "Sara has submitted. Her attempt moves to Finished.")

  await stu.done()
  await studentBrowser.close()
  await inv.done()
})

test("3. Invigilator reviews the gadget evidence and records an incident decision", async () => {
  test.skip(!attemptId, "needs the attempt from step 2")
  const inv = await actor(browser, "invigilator", "evidence-and-incident")
  const p = inv.page
  await login(p, "invigilator")
  await p.getByRole("link", { name: "Gadget evidence" }).click()
  await caption(p, "Invigilator", "Gadget evidence: every device the AI saw, with the camera photo taken at that moment.")
  await p.getByLabel("Filter by exam").selectOption(examId)
  const cards = p.getByTestId("evidence-card")
  await expect(cards).toHaveCount(2)
  await expect(cards.first()).toContainText("Mobile phone")
  await expect(cards.first()).toContainText("Sara Student")
  const img = cards.first().locator("img")
  await expect(img).toBeVisible()
  expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(640)
  await caption(p, "Invigilator", "The photo is annotated with the device box, the model's confidence and the time.", 3000)
  await p.getByRole("button", { name: /Mobile phone/ }).first().click()
  await expect(cards).toHaveCount(2)
  await linger(p)

  await caption(p, "Invigilator", "Two sightings reached the incident threshold. Review it.")
  await cards.first().getByRole("link", { name: "Review" }).click()
  await expect(p.getByText("Mobile phone detected").first()).toBeVisible()
  await p.getByLabel("Outcome").selectOption("WARNING")
  await p.getByLabel("Note").fill("Camera photos show a phone in hand twice. Student warned; no change to the result.")
  await linger(p)
  await p.getByRole("button", { name: "Record decision" }).click()
  const incidentRow = p.getByRole("row").filter({ hasText: "Sara Student" }).filter({ hasText: TITLE })
  await expect(incidentRow.locator(".badge")).toHaveText("warning")
  await caption(p, "Invigilator", "Decision recorded. The AI never penalises a student on its own.", 2500)
  await inv.done()
})

test("4. Evaluator marks the descriptive answers", async () => {
  test.skip(!attemptId, "needs a submitted attempt")
  const ev = await actor(browser, "evaluator", "marking")
  const p = ev.page
  await login(p, "evaluator")
  await caption(p, "Evaluator", "Descriptive answers waiting for marks. Objective questions were scored automatically.")
  await p.locator(".list-item").filter({ hasText: TITLE }).click()
  for (const [i, mark] of [[0, "4"], [1, "4.5"]] as const) {
    await p.getByRole("tab").nth(i).click()
    await caption(p, "Evaluator", "Marking is anonymous: the evaluator sees the answer and the model answer only.")
    await p.getByLabel(/^Mark \(0–/).first().fill(mark)
    await p.getByLabel("Comment for the student (optional)").first().fill(i === 0 ? "Clear, with correct examples." : "Good; mention pruning too.")
    await p.getByRole("button", { name: "Save mark" }).first().click()
    await expect(p.getByRole("button", { name: "Update" }).first()).toBeVisible()
  }
  await caption(p, "Evaluator", "Both answers are marked.")
  await ev.done()
})

/** Ends the exam window so results can be approved (or waits until it ends on a real stack). */
async function closeWindow() {
  const url = process.env.E2E_DATABASE_URL
  if (!url) return
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  // Prisma stores timestamps as UTC in "timestamp without time zone" columns.
  await client.query(`UPDATE "Exam" SET "endTime" = (now() AT TIME ZONE 'UTC') - interval '1 second' WHERE id = $1`, [examId])
  await client.end()
}

test("5. Admin approves and publishes results, then checks the report, evidence and audit log", async () => {
  test.skip(!attemptId, "needs a submitted attempt")
  test.skip(!process.env.E2E_DATABASE_URL, "set E2E_DATABASE_URL so the test can close the exam window")
  await closeWindow()
  const ad = await actor(browser, "admin", "approve-results")
  const p = ad.page
  await login(p, "admin")
  await caption(p, "Admin", "The admin owns accounts, results and the audit trail.")
  await p.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Staff accounts" }).click()
  await expect(p.getByText("faculty@exam.local")).toBeVisible()
  await caption(p, "Admin", "Staff accounts and their roles (admin, faculty, invigilator, evaluator).")
  await p.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Students", exact: true }).click()
  await expect(p.getByText("BSIT-2026-A").first()).toBeVisible()
  await caption(p, "Admin", "Students, grouped by batch.")
  await caption(p, "Admin", "The exam window has closed and marking is complete.", 1200)
  await p.goto(`/exams/${examId}`)
  await p.getByRole("tab", { name: "Submissions" }).click()
  await expect(p.getByText("Everything is marked")).toBeVisible()
  await caption(p, "Admin", "Check the scores, then approve and publish the results.")
  await p.getByRole("button", { name: "Approve and publish" }).click()
  await expect(p.getByRole("button", { name: "Approve and publish" })).toHaveCount(0)
  await expect(p.locator('.step[aria-current="step"]')).toContainText("Results out")
  await linger(p)

  await p.getByRole("tab", { name: "Report" }).click()
  await caption(p, "Admin", "Question-wise report for the exam (exportable as CSV).")
  await linger(p, 2000)

  await p.getByRole("link", { name: "Gadget evidence" }).click()
  await p.getByLabel("Filter by exam").selectOption(examId)
  await expect(p.getByTestId("evidence-card")).toHaveCount(2)
  await caption(p, "Admin", "Admins see the same gadget evidence log.")

  await p.getByRole("link", { name: "Audit log" }).click()
  await p.getByLabel("Action").selectOption("import_confirm")
  await expect(p.getByRole("table")).toContainText("ImportBatch")
  await p.getByRole("button", { name: "Details" }).first().click()
  await expect(p.getByText("skippedAsDuplicate")).toBeVisible()
  await caption(p, "Admin", "The audit log keeps the import, including which rows the AI flagged and what the professor decided.", 3500)
  await ad.done()
})

test("6. Student reads the published result", async () => {
  test.skip(!attemptId || !process.env.E2E_DATABASE_URL, "needs approved results")
  const stu = await actor(browser, "student", "results")
  const p = stu.page
  await login(p, "student")
  await p.getByRole("link", { name: "My results" }).click()
  const row = p.getByRole("button").filter({ hasText: TITLE })
  await expect(row).toBeVisible()
  await caption(p, "Student", "Results are visible only after the admin approved them.")
  await row.click()
  await expect(p.getByText("Clear, with correct examples.")).toBeVisible()
  await caption(p, "Student", "Each question shows its mark and the evaluator's feedback.", 3000)
  await stu.done()
})
