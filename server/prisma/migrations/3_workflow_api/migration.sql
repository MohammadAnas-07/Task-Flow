-- AlterEnum (additive; the new values are not used in this migration)
ALTER TYPE "ActivityType" ADD VALUE 'WORKFLOW_PUBLISHED';
ALTER TYPE "ActivityType" ADD VALUE 'WORKFLOW_ACTIVATED';
ALTER TYPE "ActivityType" ADD VALUE 'WORKFLOW_DEACTIVATED';

-- AlterTable
ALTER TABLE "Workflow" ADD COLUMN     "draft" JSONB;

-- AlterTable
ALTER TABLE "WorkflowRun" ADD COLUMN     "retryOfId" TEXT;

-- Size backstop like 1_workflow_model (the API caps the draft body far below this).
ALTER TABLE "Workflow" ADD CONSTRAINT "Workflow_draft_size" CHECK (octet_length("draft"::text) <= 262144);
