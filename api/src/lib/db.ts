import { AsyncLocalStorage } from "node:async_hooks"
import { PrismaPg } from "@prisma/adapter-pg"
import { Prisma, PrismaClient } from "../generated/prisma/client.js"
import { config } from "../config.js"

/** Who is acting in the current request. Set by middleware, read by the audit extension. */
export const actorContext = new AsyncLocalStorage<{ actorId?: string }>()

// Question embeddings (384 floats) are only read by the duplicate detector, which asks for them explicitly.
const base = new PrismaClient({ adapter: new PrismaPg({ connectionString: config.databaseUrl }), omit: { question: { embedding: true } } })

// Models whose writes are high-volume telemetry rather than examination data.
const NOT_AUDITED = new Set(["AuditLog", "Session", "Event", "Answer"])
const SECRET_FIELDS = ["passwordHash"]
// Large derived values that add nothing to an audit trail.
const NOISY_FIELDS = ["embedding", "snapshot"]

function clean(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === null || value === undefined) return undefined
  const json = JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v)))
  if (json && typeof json === "object" && !Array.isArray(json)) {
    for (const f of [...SECRET_FIELDS, ...NOISY_FIELDS]) delete json[f]
  }
  return json
}

function delegate(model: string) {
  const key = model.charAt(0).toLowerCase() + model.slice(1)
  return (base as any)[key]
}

export async function writeAudit(entry: {
  action: string
  entity: string
  entityId?: string | null
  before?: unknown
  after?: unknown
  actorId?: string | null
}) {
  await base.auditLog.create({
    data: {
      actorId: entry.actorId ?? actorContext.getStore()?.actorId ?? null,
      action: entry.action,
      entity: entry.entity,
      entityId: entry.entityId ?? null,
      before: clean(entry.before),
      after: clean(entry.after),
    },
  })
}

/**
 * Prisma client that writes an audit row (actor, action, entity, before, after)
 * for every create / update / delete on examination data (FR-22).
 */
export const prisma = base.$extends({
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        if (NOT_AUDITED.has(model)) return query(args)
        const a = args as any

        switch (operation) {
          case "create": {
            const result: any = await query(args)
            await writeAudit({ action: "create", entity: model, entityId: result?.id, after: result })
            return result
          }
          case "update":
          case "delete": {
            const before = await delegate(model).findUnique({ where: a.where })
            const result: any = await query(args)
            await writeAudit({
              action: operation,
              entity: model,
              entityId: before?.id ?? result?.id,
              before,
              after: operation === "update" ? result : undefined,
            })
            return result
          }
          case "upsert": {
            const before = await delegate(model).findUnique({ where: a.where })
            const result: any = await query(args)
            await writeAudit({
              action: before ? "update" : "create",
              entity: model,
              entityId: result?.id,
              before,
              after: result,
            })
            return result
          }
          case "createMany":
          case "updateMany":
          case "deleteMany": {
            const result: any = await query(args)
            await writeAudit({
              action: operation,
              entity: model,
              before: a.where ? { where: a.where } : undefined,
              after: { count: result?.count, data: a.data },
            })
            return result
          }
          default:
            return query(args)
        }
      },
    },
  },
})

export type Db = typeof prisma
export { base as rawPrisma }
