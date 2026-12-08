/**
 * Runs after `prisma migrate deploy`, connected as the schema owner (DATABASE_URL).
 * Creates the restricted runtime role exam_app and applies grants (see sql/app_role.sql).
 */
import "dotenv/config"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import pg from "pg"

const ownerUrl = process.env.DATABASE_URL
const appPassword = process.env.APP_DB_PASSWORD
if (!ownerUrl || !appPassword) {
  console.error("DATABASE_URL and APP_DB_PASSWORD are required")
  process.exit(1)
}

const sql = readFileSync(fileURLToPath(new URL("./sql/app_role.sql", import.meta.url)), "utf8")
const client = new pg.Client({ connectionString: ownerUrl })
await client.connect()
await client.query(sql)
await client.query(`ALTER ROLE exam_app PASSWORD ${client.escapeLiteral(appPassword)}`)
await client.end()
console.log("exam_app role ready")
