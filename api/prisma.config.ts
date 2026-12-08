import "dotenv/config"
import { defineConfig } from "prisma/config"

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations", seed: "tsx prisma/seed.ts" },
  // `prisma generate` does not connect, so a placeholder lets the Docker build run without secrets.
  datasource: { url: process.env.DATABASE_URL ?? "postgresql://placeholder@localhost/placeholder" },
})
