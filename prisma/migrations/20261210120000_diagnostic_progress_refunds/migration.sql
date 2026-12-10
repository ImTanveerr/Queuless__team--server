-- Lab progress and report on prescribed tests, refunds on test payments, DIAGNOSTIC notifications.
-- CreateEnum
CREATE TYPE "DiagnosticTestStatus" AS ENUM ('ORDERED', 'SAMPLE_COLLECTED', 'REPORT_READY');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'DIAGNOSTIC';

-- AlterTable
ALTER TABLE "diagnostic_payments" ADD COLUMN     "refundReason" TEXT,
ADD COLUMN     "refundedAt" TIMESTAMP(3),
ADD COLUMN     "stripeRefundId" TEXT;

-- AlterTable
ALTER TABLE "prescription_tests" ADD COLUMN     "reportName" TEXT,
ADD COLUMN     "reportReadyAt" TIMESTAMP(3),
ADD COLUMN     "reportUrl" TEXT,
ADD COLUMN     "sampleCollectedAt" TIMESTAMP(3),
ADD COLUMN     "status" "DiagnosticTestStatus" NOT NULL DEFAULT 'ORDERED';

-- CreateIndex
CREATE UNIQUE INDEX "diagnostic_payments_stripeRefundId_key" ON "diagnostic_payments"("stripeRefundId");

