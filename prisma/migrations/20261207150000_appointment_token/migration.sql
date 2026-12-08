-- AlterTable: visit tokens (nullable, so existing rows stay valid)
ALTER TABLE "appointments" ADD COLUMN     "tokenCode" TEXT,
ADD COLUMN     "tokenDate" DATE,
ADD COLUMN     "tokenNumber" INTEGER;

-- Backfill existing appointments: number them per doctor per visit day (Asia/Dhaka),
-- in booking order, so they get the same kind of token as new bookings.
WITH ranked AS (
    SELECT
        a."id",
        (s."startDateTime" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Dhaka')::date AS visit_day,
        ROW_NUMBER() OVER (
            PARTITION BY a."doctorId", (s."startDateTime" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Dhaka')::date
            ORDER BY a."createdAt", a."id"
        ) AS n,
        UPPER(RIGHT(REPLACE(a."doctorId", '-', ''), 4)) AS doctor_code
    FROM "appointments" a
    JOIN "schedules" s ON s."id" = a."scheduleId"
)
UPDATE "appointments" a
SET "tokenDate"   = r.visit_day,
    "tokenNumber" = r.n,
    "tokenCode"   = 'PH-' || TO_CHAR(r.visit_day, 'YYMMDD') || '-' || r.doctor_code || '-' || LPAD(r.n::text, 2, '0')
FROM ranked r
WHERE a."id" = r."id";

-- CreateIndex
CREATE UNIQUE INDEX "appointments_doctorId_tokenDate_tokenNumber_key" ON "appointments"("doctorId", "tokenDate", "tokenNumber");
