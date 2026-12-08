import z from "zod";
import { Weekday } from "../../../generated/prisma/enums";
import { TIME_PATTERN } from "../../utils/clinicTime";

const time = (label: string) => z.string().regex(TIME_PATTERN, `${label} must be HH:mm (24-hour), e.g. 18:00`);

const updateClinicSettingsZodSchema = z.object({
    officeStartTime: time("Office opening time").optional(),
    officeEndTime: time("Office closing time").optional(),
    slotDurationMinutes: z.number().int().min(5, "At least 5 minutes per patient").max(240, "At most 240 minutes per patient").optional(),
    bookingWindowDays: z.number().int().min(1).max(60, "Patients can book at most 60 days ahead").optional(),
});

const replaceMyAvailabilityZodSchema = z.object({
    slots: z
        .array(
            z.object({
                dayOfWeek: z.enum(Weekday),
                startTime: time("Start time"),
                endTime: time("End time"),
            }),
        )
        .max(50, "Too many sessions"),
});

export const AvailabilityValidation = {
    updateClinicSettingsZodSchema,
    replaceMyAvailabilityZodSchema,
};
