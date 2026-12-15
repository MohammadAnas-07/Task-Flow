-- AlterTable
ALTER TABLE "WorkflowRun" ADD COLUMN     "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "context" JSONB,
ADD COLUMN     "depth" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "resumeAt" TIMESTAMP(3),
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex
CREATE INDEX "WorkflowRun_projectId_createdAt_idx" ON "WorkflowRun"("projectId", "createdAt");

-- Size backstop like 1_workflow_model (the engine caps context at 8 KB; this only stops writers that bypass it).
ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_context_size" CHECK (octet_length("context"::text) <= 65536);
