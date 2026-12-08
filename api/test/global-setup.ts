/** Recreates the test schema from the migration files once per test run. */
import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import pg from "pg"

export default async function setup() {
  const url = process.env.TEST_DATABASE_URL ?? "postgresql://exam:exam@localhost:5432/exam_test"
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  await client.query("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;")
  const dir = fileURLToPath(new URL("../prisma/migrations/", import.meta.url))
  for (const name of readdirSync(dir).filter((d) => !d.includes(".")).sort()) {
    await client.query(readFileSync(`${dir}${name}/migration.sql`, "utf8"))
  }
  // Same restricted runtime role as production, used by the audit immutability test.
  await client.query(readFileSync(fileURLToPath(new URL("../prisma/sql/app_role.sql", import.meta.url)), "utf8"))
  await client.query("ALTER ROLE exam_app PASSWORD 'exam_app_test'")
  await client.end()
}
