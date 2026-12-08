-- Structured prescriptions: medicines and tests as rows; free text becomes optional advice.
CREATE TYPE "MealTiming" AS ENUM ('BEFORE_MEAL', 'AFTER_MEAL');

ALTER TABLE "prescriptions" ALTER COLUMN "instructions" DROP NOT NULL;

CREATE TABLE "prescription_medicines" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "dosage" TEXT,
    "morning" BOOLEAN NOT NULL DEFAULT false,
    "noon" BOOLEAN NOT NULL DEFAULT false,
    "night" BOOLEAN NOT NULL DEFAULT false,
    "mealTiming" "MealTiming" NOT NULL DEFAULT 'AFTER_MEAL',
    "duration" TEXT,
    "notes" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "prescriptionId" TEXT NOT NULL,
    CONSTRAINT "prescription_medicines_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "prescription_tests" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "notes" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "prescriptionId" TEXT NOT NULL,
    CONSTRAINT "prescription_tests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "prescription_medicines_prescriptionId_idx" ON "prescription_medicines"("prescriptionId");
CREATE INDEX "prescription_tests_prescriptionId_idx" ON "prescription_tests"("prescriptionId");

ALTER TABLE "prescription_medicines" ADD CONSTRAINT "prescription_medicines_prescriptionId_fkey"
    FOREIGN KEY ("prescriptionId") REFERENCES "prescriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "prescription_tests" ADD CONSTRAINT "prescription_tests_prescriptionId_fkey"
    FOREIGN KEY ("prescriptionId") REFERENCES "prescriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
