-- AI duplicate detection: cached sentence embedding (all-MiniLM-L6-v2, 384 floats) per question.
ALTER TABLE "Question" ADD COLUMN "embedding" REAL[] DEFAULT ARRAY[]::REAL[];

-- Import preview keeps the duplicate report and can target an exam's question paper.
ALTER TABLE "ImportBatch" ADD COLUMN "duplicates" JSONB;
ALTER TABLE "ImportBatch" ADD COLUMN "examId" TEXT;

-- AI gadget detection: phones, tablets, laptops and second screens seen on the camera.
ALTER TYPE "EventType" ADD VALUE 'GADGET_DETECTED';
-- Detection details, e.g. {"device":"PHONE","label":"cell phone","confidence":0.82,"box":[x,y,w,h]}
ALTER TABLE "Event" ADD COLUMN "detail" JSONB;
