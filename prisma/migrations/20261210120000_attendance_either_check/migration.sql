-- Per-employee exception: office network OR GPS is enough to punch.
ALTER TABLE "attendance_employees" ADD COLUMN "allow_either_check" BOOLEAN NOT NULL DEFAULT false;
