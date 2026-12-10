-- Diagnostic test catalog, catalog links + prices on prescribed tests, and patients' test payments.
-- AlterTable
ALTER TABLE "prescription_tests" ADD COLUMN     "diagnosticTestId" TEXT,
ADD COLUMN     "price" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "diagnostic_tests" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "description" TEXT,
    "preparation" TEXT,
    "price" DOUBLE PRECISION NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "diagnostic_tests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "diagnostic_payments" (
    "id" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "transactionId" UUID NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'UNPAID',
    "method" "PaymentMethod",
    "paidAt" TIMESTAMP(3),
    "stripeSessionId" TEXT,
    "stripeEventId" TEXT,
    "paymentGatewayData" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "prescriptionId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,

    CONSTRAINT "diagnostic_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "diagnostic_tests_name_key" ON "diagnostic_tests"("name");

-- CreateIndex
CREATE INDEX "diagnostic_tests_isActive_idx" ON "diagnostic_tests"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "diagnostic_payments_transactionId_key" ON "diagnostic_payments"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "diagnostic_payments_stripeEventId_key" ON "diagnostic_payments"("stripeEventId");

-- CreateIndex
CREATE UNIQUE INDEX "diagnostic_payments_prescriptionId_key" ON "diagnostic_payments"("prescriptionId");

-- CreateIndex
CREATE INDEX "diagnostic_payments_patientId_idx" ON "diagnostic_payments"("patientId");

-- CreateIndex
CREATE INDEX "diagnostic_payments_status_idx" ON "diagnostic_payments"("status");

-- CreateIndex
CREATE INDEX "prescription_tests_diagnosticTestId_idx" ON "prescription_tests"("diagnosticTestId");

-- AddForeignKey
ALTER TABLE "diagnostic_payments" ADD CONSTRAINT "diagnostic_payments_prescriptionId_fkey" FOREIGN KEY ("prescriptionId") REFERENCES "prescriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diagnostic_payments" ADD CONSTRAINT "diagnostic_payments_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescription_tests" ADD CONSTRAINT "prescription_tests_diagnosticTestId_fkey" FOREIGN KEY ("diagnosticTestId") REFERENCES "diagnostic_tests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

