-- AlterTable
ALTER TABLE "Question" ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Backfill: existing questions are tagged with their topic and category (lowercase, hyphenated).
UPDATE "Question"
SET "tags" = ARRAY(
  SELECT DISTINCT trim(both '-' from lower(regexp_replace(trim(x), '[^A-Za-z0-9]+', '-', 'g')))
  FROM unnest(ARRAY["topic", "category"]) AS x
  WHERE trim(x) <> ''
)
WHERE cardinality("tags") = 0;

-- CreateIndex
CREATE INDEX "Question_tags_idx" ON "Question" USING GIN ("tags");
