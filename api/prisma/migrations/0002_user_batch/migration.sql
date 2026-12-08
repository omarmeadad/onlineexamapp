-- AlterTable
ALTER TABLE "User" ADD COLUMN     "batch" VARCHAR(60);

-- CreateIndex
CREATE INDEX "User_batch_idx" ON "User"("batch");
