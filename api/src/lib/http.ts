import type { NextFunction, Request, Response } from "express"
import { ZodError, type ZodTypeAny, type z } from "zod"

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message)
  }
}

export const badRequest = (msg: string, details?: unknown) => new HttpError(400, msg, details)
export const forbidden = (msg = "Forbidden") => new HttpError(403, msg)
export const notFound = (msg = "Not found") => new HttpError(404, msg)
export const conflict = (msg: string, details?: unknown) => new HttpError(409, msg, details)

/** Parse and replace req.body / req.query / req.params with validated values (NFR-03). */
export function validate(schemas: { body?: ZodTypeAny; query?: ZodTypeAny; params?: ZodTypeAny }) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (schemas.body) req.body = schemas.body.parse(req.body)
    if (schemas.params) req.params = schemas.params.parse(req.params)
    if (schemas.query) (req as any).validQuery = schemas.query.parse(req.query)
    next()
  }
}

export function q<T extends ZodTypeAny>(req: Request, _schema: T): z.infer<T> {
  return (req as any).validQuery
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    return res.status(400).json({ error: "Invalid input", details: err.issues })
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, details: err.details })
  }
  const code = (err as any)?.code
  if (code === "P2002") return res.status(409).json({ error: "Already exists" })
  if (code === "P2025") return res.status(404).json({ error: "Not found" })
  if (code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "File is larger than 5 MB" })
  console.error(err)
  res.status(500).json({ error: "Internal server error" })
}
