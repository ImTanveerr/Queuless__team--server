import { z } from 'zod';

const optionalText = (max: number, what: string) =>
    z.string(`${what} must be text`).trim().max(max, `${what} must be under ${max} characters`)
        .transform((value) => value || null).nullable().optional();

const medicineSchema = z.object({
    name: z.string("Medicine name is required").trim().min(1, "Medicine name is required").max(120, "Medicine name is too long"),
    dosage: optionalText(60, "Dosage"),
    morning: z.boolean().default(false),
    noon: z.boolean().default(false),
    night: z.boolean().default(false),
    mealTiming: z.enum(["BEFORE_MEAL", "AFTER_MEAL"], "Meal timing must be BEFORE_MEAL or AFTER_MEAL").default("AFTER_MEAL"),
    duration: optionalText(40, "Duration"),
    notes: optionalText(200, "Medicine note"),
});

// Tests come from the admin's diagnostic catalog: the doctor picks one and may add a note.
const testSchema = z.object({
    diagnosticTestId: z.uuid("Pick the test from the list"),
    notes: optionalText(200, "Test note"),
});

const medicines = z.array(medicineSchema).max(30, "At most 30 medicines");
const tests = z.array(testSchema).max(30, "At most 30 tests");
const advice = optionalText(3000, "Advice");
const followUpDate = z.string("Follow-up date must be a valid date")
    .refine((value) => !Number.isNaN(new Date(value).getTime()), "Follow-up date must be a valid date");

const createPrescriptionZodSchema = z.object({
    appointmentId: z.string("Appointment ID is required"),
    instructions: advice,
    followUpDate,
    medicines: medicines.default([]),
    tests: tests.default([]),
}).refine(
    (data) => data.medicines.length > 0 || data.tests.length > 0 || !!data.instructions,
    "Add at least one medicine, test or advice",
);

const updatePrescriptionZodSchema = z.object({
    instructions: advice,
    followUpDate: followUpDate.optional(),
    medicines: medicines.optional(),
    tests: tests.optional(),
});

export const PrescriptionValidation = {
    createPrescriptionZodSchema,
    updatePrescriptionZodSchema
};
