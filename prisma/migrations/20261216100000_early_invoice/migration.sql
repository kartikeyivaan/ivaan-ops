-- CreateEnum
CREATE TYPE "EarlyInvoiceStatus" AS ENUM ('REQUESTED', 'INVOICED', 'REJECTED', 'WITHDRAWN', 'CANCELLED', 'COMPLETED');

-- AlterTable
ALTER TABLE "invoice_handovers" ADD COLUMN     "correction_note" TEXT,
ADD COLUMN     "early_invoice_qty" JSONB,
ADD COLUMN     "early_invoice_request_id" UUID;

-- CreateTable
CREATE TABLE "early_invoice_requests" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "proforma_invoice_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "status" "EarlyInvoiceStatus" NOT NULL DEFAULT 'REQUESTED',
    "vehicle_no" TEXT NOT NULL,
    "requested_by" UUID NOT NULL,
    "invoice_number" TEXT,
    "invoice_date" DATE,
    "recorded_by" UUID,
    "recorded_at" TIMESTAMP(3),
    "closed_reason" TEXT,
    "closed_by" UUID,
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "early_invoice_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "early_invoice_lines" (
    "id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "proforma_invoice_item_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "qty" DECIMAL(12,3) NOT NULL,
    "dispatched_qty" DECIMAL(12,3) NOT NULL DEFAULT 0,
    "rate" DECIMAL(14,4) NOT NULL,
    "gst_rate" DECIMAL(5,2) NOT NULL,

    CONSTRAINT "early_invoice_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "early_invoice_requests_company_id_status_idx" ON "early_invoice_requests"("company_id", "status");

-- CreateIndex
CREATE INDEX "early_invoice_requests_proforma_invoice_id_idx" ON "early_invoice_requests"("proforma_invoice_id");

-- CreateIndex
CREATE INDEX "early_invoice_lines_request_id_idx" ON "early_invoice_lines"("request_id");

-- CreateIndex
CREATE INDEX "invoice_handovers_early_invoice_request_id_idx" ON "invoice_handovers"("early_invoice_request_id");

-- AddForeignKey
ALTER TABLE "invoice_handovers" ADD CONSTRAINT "invoice_handovers_early_invoice_request_id_fkey" FOREIGN KEY ("early_invoice_request_id") REFERENCES "early_invoice_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "early_invoice_requests" ADD CONSTRAINT "early_invoice_requests_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "early_invoice_requests" ADD CONSTRAINT "early_invoice_requests_proforma_invoice_id_fkey" FOREIGN KEY ("proforma_invoice_id") REFERENCES "proforma_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "early_invoice_requests" ADD CONSTRAINT "early_invoice_requests_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "early_invoice_requests" ADD CONSTRAINT "early_invoice_requests_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "early_invoice_requests" ADD CONSTRAINT "early_invoice_requests_recorded_by_fkey" FOREIGN KEY ("recorded_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "early_invoice_lines" ADD CONSTRAINT "early_invoice_lines_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "early_invoice_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "early_invoice_lines" ADD CONSTRAINT "early_invoice_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Only one request per PI may be waiting for Accounts at a time.
CREATE UNIQUE INDEX "early_invoice_requests_one_requested_per_pi"
ON "early_invoice_requests"("proforma_invoice_id") WHERE "status" = 'REQUESTED';
