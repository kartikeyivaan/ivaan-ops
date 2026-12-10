-- CreateEnum
CREATE TYPE "AttendanceEmployeeMode" AS ENUM ('SELF', 'MANUAL');

-- CreateEnum
CREATE TYPE "AttendancePunchType" AS ENUM ('IN', 'OUT');

-- CreateEnum
CREATE TYPE "AttendancePunchSource" AS ENUM ('AUTO', 'MANUAL');

-- CreateEnum
CREATE TYPE "AttendanceCorrectionType" AS ENUM ('MISSING_IN', 'MISSING_OUT', 'WRONG_IN_TIME', 'WRONG_OUT_TIME', 'FORGOT_TO_PUNCH', 'WORKED_OUTSIDE_OFFICE');

-- CreateEnum
CREATE TYPE "AttendanceCorrectionStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "AttendanceLeaveStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AttendanceLeaveCategory" AS ENUM ('PERSONAL', 'MEDICAL', 'FAMILY', 'OTHER');

-- CreateEnum
CREATE TYPE "AttendanceDayPart" AS ENUM ('FULL_DAY', 'FIRST_HALF', 'SECOND_HALF');

-- CreateEnum
CREATE TYPE "AttendanceDayEntryStatus" AS ENUM ('PRESENT', 'LEAVE', 'ABSENT');

-- CreateEnum
CREATE TYPE "AttendanceMonthState" AS ENUM ('OPEN', 'FINALIZED');

-- CreateTable
CREATE TABLE "attendance_settings" (
    "id" UUID NOT NULL,
    "qr_required" BOOLEAN NOT NULL DEFAULT false,
    "default_shift_start" TEXT NOT NULL DEFAULT '10:00',
    "default_shift_end" TEXT NOT NULL DEFAULT '18:30',
    "late_grace_minutes" INTEGER NOT NULL DEFAULT 5,
    "early_grace_minutes" INTEGER NOT NULL DEFAULT 0,
    "very_late_limit_minutes" INTEGER NOT NULL DEFAULT 60,
    "marks_per_penalty" INTEGER NOT NULL DEFAULT 3,
    "penalty_days" DECIMAL(5,3) NOT NULL DEFAULT 0.5,
    "absence_cost_days" DECIMAL(5,3) NOT NULL DEFAULT 1.25,
    "correction_window_days" INTEGER NOT NULL DEFAULT 7,
    "leave_backdate_window_days" INTEGER NOT NULL DEFAULT 7,
    "punches_per_window" INTEGER NOT NULL DEFAULT 10,
    "updated_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_locations" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "radius_m" INTEGER NOT NULL DEFAULT 100,
    "max_accuracy_m" INTEGER NOT NULL DEFAULT 100,
    "allowed_ips" TEXT[],
    "qr_secret_version" INTEGER NOT NULL DEFAULT 1,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_locations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_employees" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "mode" "AttendanceEmployeeMode" NOT NULL DEFAULT 'SELF',
    "name" TEXT NOT NULL,
    "employee_code" TEXT,
    "mobile" TEXT,
    "designation" TEXT,
    "reports_to_id" UUID,
    "location_id" UUID,
    "join_date" DATE NOT NULL,
    "exit_date" DATE,
    "self_punch_from" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "shift_start" TEXT NOT NULL DEFAULT '10:00',
    "shift_end" TEXT NOT NULL DEFAULT '18:30',
    "weekly_off_days" INTEGER[],
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_employees_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_employee_shifts" (
    "id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "effective_from" DATE NOT NULL,
    "shift_start" TEXT NOT NULL,
    "shift_end" TEXT NOT NULL,
    "weekly_off_days" INTEGER[],
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_employee_shifts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_holidays" (
    "id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "name" TEXT NOT NULL,
    "note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_holidays_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_punches" (
    "id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "type" "AttendancePunchType" NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "source" "AttendancePunchSource" NOT NULL DEFAULT 'AUTO',
    "location_id" UUID,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "accuracy_m" DOUBLE PRECISION,
    "distance_m" DOUBLE PRECISION,
    "ip" TEXT,
    "qr_verified" BOOLEAN NOT NULL DEFAULT false,
    "correction_id" UUID,
    "day_entry_id" UUID,
    "reason" TEXT,
    "created_by" UUID,
    "voided_at" TIMESTAMP(3),
    "voided_by" UUID,
    "void_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_punches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_attempts" (
    "id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "location_id" UUID,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "accuracy_m" DOUBLE PRECISION,
    "distance_m" DOUBLE PRECISION,
    "failed_check" TEXT NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "attendance_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_corrections" (
    "id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "type" "AttendanceCorrectionType" NOT NULL,
    "proposed_in" TIMESTAMP(3),
    "proposed_out" TIMESTAMP(3),
    "reason" TEXT NOT NULL,
    "attachment_url" TEXT,
    "status" "AttendanceCorrectionStatus" NOT NULL DEFAULT 'PENDING',
    "approver_id" UUID,
    "decided_at" TIMESTAMP(3),
    "decision_comment" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_corrections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_leaves" (
    "id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "from_date" DATE NOT NULL,
    "to_date" DATE NOT NULL,
    "day_part" "AttendanceDayPart" NOT NULL DEFAULT 'FULL_DAY',
    "category" "AttendanceLeaveCategory" NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "AttendanceLeaveStatus" NOT NULL DEFAULT 'PENDING',
    "approver_id" UUID,
    "decided_at" TIMESTAMP(3),
    "decision_comment" TEXT,
    "cancelled_by" UUID,
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_leaves_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_leave_days" (
    "id" UUID NOT NULL,
    "leave_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "day_part" "AttendanceDayPart" NOT NULL DEFAULT 'FULL_DAY',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_leave_days_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_day_entries" (
    "id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "status" "AttendanceDayEntryStatus" NOT NULL,
    "day_part" "AttendanceDayPart" NOT NULL DEFAULT 'FULL_DAY',
    "in_at" TIMESTAMP(3),
    "out_at" TIMESTAMP(3),
    "reason" TEXT,
    "entered_by" UUID NOT NULL,
    "voided_at" TIMESTAMP(3),
    "voided_by" UUID,
    "void_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_day_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_months" (
    "id" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "state" "AttendanceMonthState" NOT NULL DEFAULT 'OPEN',
    "version" INTEGER NOT NULL DEFAULT 0,
    "finalized_by" UUID,
    "finalized_at" TIMESTAMP(3),
    "reopened_by" UUID,
    "reopened_at" TIMESTAMP(3),
    "reopen_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_months_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_month_snapshots" (
    "id" UUID NOT NULL,
    "month_id" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "employee_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "calendar_days" INTEGER NOT NULL,
    "present_days" DECIMAL(6,3) NOT NULL,
    "half_days" INTEGER NOT NULL,
    "leave_days" DECIMAL(6,3) NOT NULL,
    "holiday_days" INTEGER NOT NULL,
    "weekly_off_days" INTEGER NOT NULL,
    "absent_days" INTEGER NOT NULL,
    "incomplete_days" INTEGER NOT NULL,
    "very_late_days" INTEGER NOT NULL,
    "late_marks" INTEGER NOT NULL,
    "early_marks" INTEGER NOT NULL,
    "absence_deduction" DECIMAL(7,3) NOT NULL,
    "half_day_deduction" DECIMAL(7,3) NOT NULL,
    "penalty_deduction" DECIMAL(7,3) NOT NULL,
    "total_deductions" DECIMAL(7,3) NOT NULL,
    "payable_days" DECIMAL(7,3) NOT NULL,
    "detail" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_month_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "attendance_employees_user_id_key" ON "attendance_employees"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_employees_employee_code_key" ON "attendance_employees"("employee_code");

-- CreateIndex
CREATE INDEX "attendance_employees_reports_to_id_idx" ON "attendance_employees"("reports_to_id");

-- CreateIndex
CREATE INDEX "attendance_employees_mode_is_active_idx" ON "attendance_employees"("mode", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_employee_shifts_employee_id_effective_from_key" ON "attendance_employee_shifts"("employee_id", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_holidays_date_key" ON "attendance_holidays"("date");

-- CreateIndex
CREATE INDEX "attendance_punches_employee_id_date_idx" ON "attendance_punches"("employee_id", "date");

-- CreateIndex
CREATE INDEX "attendance_punches_correction_id_idx" ON "attendance_punches"("correction_id");

-- CreateIndex
CREATE INDEX "attendance_punches_day_entry_id_idx" ON "attendance_punches"("day_entry_id");

-- CreateIndex
CREATE INDEX "attendance_attempts_employee_id_at_idx" ON "attendance_attempts"("employee_id", "at");

-- CreateIndex
CREATE INDEX "attendance_corrections_employee_id_date_idx" ON "attendance_corrections"("employee_id", "date");

-- CreateIndex
CREATE INDEX "attendance_corrections_status_idx" ON "attendance_corrections"("status");

-- CreateIndex
CREATE INDEX "attendance_leaves_employee_id_from_date_idx" ON "attendance_leaves"("employee_id", "from_date");

-- CreateIndex
CREATE INDEX "attendance_leaves_status_idx" ON "attendance_leaves"("status");

-- CreateIndex
CREATE INDEX "attendance_leave_days_employee_id_date_idx" ON "attendance_leave_days"("employee_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_leave_days_leave_id_date_key" ON "attendance_leave_days"("leave_id", "date");

-- CreateIndex
CREATE INDEX "attendance_day_entries_employee_id_date_idx" ON "attendance_day_entries"("employee_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_months_month_key" ON "attendance_months"("month");

-- CreateIndex
CREATE INDEX "attendance_month_snapshots_employee_id_idx" ON "attendance_month_snapshots"("employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_month_snapshots_month_employee_id_version_key" ON "attendance_month_snapshots"("month", "employee_id", "version");

-- AddForeignKey
ALTER TABLE "attendance_employees" ADD CONSTRAINT "attendance_employees_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_employees" ADD CONSTRAINT "attendance_employees_reports_to_id_fkey" FOREIGN KEY ("reports_to_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_employees" ADD CONSTRAINT "attendance_employees_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "attendance_locations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_employee_shifts" ADD CONSTRAINT "attendance_employee_shifts_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "attendance_employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_punches" ADD CONSTRAINT "attendance_punches_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "attendance_employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_punches" ADD CONSTRAINT "attendance_punches_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "attendance_locations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_punches" ADD CONSTRAINT "attendance_punches_correction_id_fkey" FOREIGN KEY ("correction_id") REFERENCES "attendance_corrections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_punches" ADD CONSTRAINT "attendance_punches_day_entry_id_fkey" FOREIGN KEY ("day_entry_id") REFERENCES "attendance_day_entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_punches" ADD CONSTRAINT "attendance_punches_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_attempts" ADD CONSTRAINT "attendance_attempts_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "attendance_employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_attempts" ADD CONSTRAINT "attendance_attempts_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "attendance_locations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_corrections" ADD CONSTRAINT "attendance_corrections_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "attendance_employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_corrections" ADD CONSTRAINT "attendance_corrections_approver_id_fkey" FOREIGN KEY ("approver_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_leaves" ADD CONSTRAINT "attendance_leaves_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "attendance_employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_leaves" ADD CONSTRAINT "attendance_leaves_approver_id_fkey" FOREIGN KEY ("approver_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_leave_days" ADD CONSTRAINT "attendance_leave_days_leave_id_fkey" FOREIGN KEY ("leave_id") REFERENCES "attendance_leaves"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_leave_days" ADD CONSTRAINT "attendance_leave_days_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "attendance_employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_day_entries" ADD CONSTRAINT "attendance_day_entries_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "attendance_employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_day_entries" ADD CONSTRAINT "attendance_day_entries_entered_by_fkey" FOREIGN KEY ("entered_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_months" ADD CONSTRAINT "attendance_months_finalized_by_fkey" FOREIGN KEY ("finalized_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_month_snapshots" ADD CONSTRAINT "attendance_month_snapshots_month_id_fkey" FOREIGN KEY ("month_id") REFERENCES "attendance_months"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_month_snapshots" ADD CONSTRAINT "attendance_month_snapshots_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "attendance_employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

