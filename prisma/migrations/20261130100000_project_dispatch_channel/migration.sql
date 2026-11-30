-- Project Dispatch channel (PRD v0.3)
-- Project status Dropped
ALTER TYPE "ProjectStatus" ADD VALUE 'DROPPED';

-- Soft delete for projects
ALTER TABLE "projects" ADD COLUMN "deleted_at" TIMESTAMP(3);

-- Origin of each serial before auto-transfer into ISE, used to return it on cancel
ALTER TABLE "project_dispatch_line_serials"
  ADD COLUMN "origin_company_id" UUID,
  ADD COLUMN "origin_warehouse_id" UUID;

-- Cancel request / approval workflow
ALTER TABLE "project_dispatches"
  ADD COLUMN "cancel_reason" TEXT,
  ADD COLUMN "cancel_requested_by" UUID,
  ADD COLUMN "cancel_requested_at" TIMESTAMP(3),
  ADD COLUMN "cancel_decided_by" UUID,
  ADD COLUMN "cancel_decided_at" TIMESTAMP(3),
  ADD COLUMN "cancel_remarks" TEXT;
