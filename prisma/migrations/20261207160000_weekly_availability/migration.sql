-- Replaces admin-created dated slots (schedules + doctor_schedules) with:
--   * clinic_settings: office hours + minutes per patient, edited by admins
--   * doctor_availabilities: each doctor's recurring weekly sessions
--   * appointments carry their own session window, expected time and per-session serial.

-- CreateEnum
CREATE TYPE "Weekday" AS ENUM ('SATURDAY', 'SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY');

-- Appointments: add the session columns as nullable, backfill from the old schedule rows,
-- then make them required.
ALTER TABLE "appointments"
ADD COLUMN "sessionStart" TIMESTAMP(3),
ADD COLUMN "sessionEnd"   TIMESTAMP(3),
ADD COLUMN "expectedTime" TIMESTAMP(3);

UPDATE "appointments" a
SET "sessionStart" = s."startDateTime",
    "sessionEnd"   = s."endDateTime",
    "expectedTime" = s."startDateTime"
FROM "schedules" s
WHERE s."id" = a."scheduleId";

ALTER TABLE "appointments"
ALTER COLUMN "sessionStart" SET NOT NULL,
ALTER COLUMN "sessionEnd"   SET NOT NULL,
ALTER COLUMN "expectedTime" SET NOT NULL;

-- Cancelled appointments give their serial back (the token code keeps it for the record).
UPDATE "appointments" SET "tokenNumber" = NULL WHERE "status" = 'CANCELED';

-- DropForeignKey
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_scheduleId_fkey";
ALTER TABLE "doctor_schedules" DROP CONSTRAINT "doctor_schedules_doctorId_fkey";
ALTER TABLE "doctor_schedules" DROP CONSTRAINT "doctor_schedules_scheduleId_fkey";

-- DropIndex
DROP INDEX "appointments_doctorId_tokenDate_tokenNumber_key";
DROP INDEX "appointments_scheduleId_idx";

-- AlterTable
ALTER TABLE "appointments" DROP COLUMN "scheduleId";

-- DropTable
DROP TABLE "doctor_schedules";
DROP TABLE "schedules";

-- CreateTable
CREATE TABLE "clinic_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "officeStartTime" TEXT NOT NULL DEFAULT '08:00',
    "officeEndTime" TEXT NOT NULL DEFAULT '23:00',
    "slotDurationMinutes" INTEGER NOT NULL DEFAULT 20,
    "bookingWindowDays" INTEGER NOT NULL DEFAULT 14,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clinic_settings_pkey" PRIMARY KEY ("id")
);

INSERT INTO "clinic_settings" ("id", "updatedAt") VALUES (1, CURRENT_TIMESTAMP);

-- CreateTable
CREATE TABLE "doctor_availabilities" (
    "id" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "dayOfWeek" "Weekday" NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "doctor_availabilities_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "doctor_availabilities_doctorId_idx" ON "doctor_availabilities"("doctorId");
CREATE UNIQUE INDEX "doctor_availabilities_doctorId_dayOfWeek_startTime_key" ON "doctor_availabilities"("doctorId", "dayOfWeek", "startTime");
CREATE INDEX "appointments_sessionStart_idx" ON "appointments"("sessionStart");
CREATE UNIQUE INDEX "appointments_doctorId_sessionStart_tokenNumber_key" ON "appointments"("doctorId", "sessionStart", "tokenNumber");

-- AddForeignKey
ALTER TABLE "doctor_availabilities" ADD CONSTRAINT "doctor_availabilities_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "doctor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
