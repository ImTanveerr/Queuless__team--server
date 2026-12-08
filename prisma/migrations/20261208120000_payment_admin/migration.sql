-- Admin payment management: refunds, payment method, paid timestamp.
ALTER TYPE "PaymentStatus" ADD VALUE 'REFUNDED';

CREATE TYPE "PaymentMethod" AS ENUM ('CARD', 'CASH');

ALTER TABLE "payments"
    ADD COLUMN "method" "PaymentMethod",
    ADD COLUMN "paidAt" TIMESTAMP(3),
    ADD COLUMN "refundedAt" TIMESTAMP(3),
    ADD COLUMN "refundReason" TEXT,
    ADD COLUMN "stripeRefundId" TEXT;

CREATE UNIQUE INDEX "payments_stripeRefundId_key" ON "payments"("stripeRefundId");
CREATE INDEX "payments_status_idx" ON "payments"("status");

-- Every payment recorded so far came through Stripe Checkout; it was marked paid at its last update.
UPDATE "payments" SET "method" = 'CARD', "paidAt" = "updatedAt" WHERE "status" = 'PAID';
