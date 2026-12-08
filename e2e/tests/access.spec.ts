/**
 * Role-based access in the UI and the API for the new features, plus sign-in failure.
 * Independent of the journey: uses only the seeded demo accounts. Six sign-ins in total,
 * so this file and the journey (nine) stay under the login rate limit (20 per 15 min per IP).
 */
import { expect, test, type Browser } from "@playwright/test"
import { actor, launch, login, type RoleName } from "./support"

let browser: Browser
test.beforeAll(async () => { browser = await launch() })
test.afterAll(async () => { await browser?.close() })

test("signed-out users are sent to sign in, and a wrong password is refused", async () => {
  const a = await actor(browser, "student", "access-signed-out")
  await a.page.goto("/evidence")
  await expect(a.page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await a.page.getByLabel("Email").fill("faculty@exam.local")
  await a.page.getByLabel("Password").fill("not-the-password")
  await a.page.getByRole("button", { name: "Sign in" }).click()
  await expect(a.page.getByRole("alert")).toBeVisible()
  await a.context.close()
})

// api: expected status for GET /api/questions/duplicates (AI duplicate scan) and GET /api/evidence (gadget log)
const cases: { role: RoleName; sees: string[]; hidden: string[]; blockedPath: string; api: [number, number] }[] = [
  { role: "student", sees: ["My exams", "My results"], hidden: ["Question bank", "Gadget evidence"], blockedPath: "/questions/import", api: [403, 403] },
  { role: "faculty", sees: ["Exams", "Question bank"], hidden: ["Gadget evidence", "Incidents"], blockedPath: "/evidence", api: [200, 403] },
  { role: "evaluator", sees: ["Marking"], hidden: ["Question bank", "Gadget evidence"], blockedPath: "/evidence", api: [403, 403] },
  { role: "invigilator", sees: ["Incidents", "Gadget evidence"], hidden: ["Question bank", "Exams"], blockedPath: "/questions", api: [403, 200] },
  { role: "admin", sees: ["Question bank", "Gadget evidence", "Audit log"], hidden: [], blockedPath: "/my-exams", api: [200, 200] },
]

for (const c of cases) {
  test(`${c.role}: navigation, route guards and AI endpoints match the role`, async () => {
    const a = await actor(browser, c.role, `access-${c.role}`)
    await login(a.page, c.role)
    const nav = a.page.getByRole("navigation", { name: "Main" })
    for (const s of c.sees) await expect(nav.getByRole("link", { name: s, exact: true })).toBeVisible()
    for (const h of c.hidden) await expect(nav.getByRole("link", { name: h, exact: true })).toHaveCount(0)
    await a.page.goto(c.blockedPath)
    await expect(a.page).not.toHaveURL(new RegExp(`${c.blockedPath}$`))
    expect((await a.page.request.get("/api/questions/duplicates")).status(), "duplicate scan").toBe(c.api[0])
    expect((await a.page.request.get("/api/evidence")).status(), "gadget evidence").toBe(c.api[1])
    await a.context.close()
  })
}
