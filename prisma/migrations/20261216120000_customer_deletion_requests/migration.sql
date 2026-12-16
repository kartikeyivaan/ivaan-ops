-- CreateEnum
CREATE TYPE "CustomerDeletionStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "customer_deletion_requests" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "status" "CustomerDeletionStatus" NOT NULL DEFAULT 'PENDING',
    "reason" TEXT NOT NULL,
    "requested_by" UUID NOT NULL,
    "decided_by" UUID,
    "decided_at" TIMESTAMP(3),
    "rejection_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_deletion_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "customer_deletion_requests_status_idx" ON "customer_deletion_requests"("status");

-- CreateIndex
CREATE INDEX "customer_deletion_requests_customer_id_idx" ON "customer_deletion_requests"("customer_id");

-- AddForeignKey
ALTER TABLE "customer_deletion_requests" ADD CONSTRAINT "customer_deletion_requests_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_deletion_requests" ADD CONSTRAINT "customer_deletion_requests_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_deletion_requests" ADD CONSTRAINT "customer_deletion_requests_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Only one request per customer may be waiting for a Super Admin at a time.
CREATE UNIQUE INDEX "customer_deletion_requests_one_pending_per_customer"
ON "customer_deletion_requests"("customer_id") WHERE "status" = 'PENDING';
