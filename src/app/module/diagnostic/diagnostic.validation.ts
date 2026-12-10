import { z } from "zod";

const optionalText = (max: number, what: string) =>
    z.string(`${what} must be text`).trim().max(max, `${what} must be under ${max} characters`)
        .transform((value) => value || null).nullable().optional();

const price = z.number("Price must be a number")
    .positive("Price must be more than 0")
    .max(1_000_000, "Price is too high")
    .transform((value) => Math.round(value * 100) / 100);

const createDiagnosticTestZodSchema = z.object({
    name: z.string("Test name is required").trim().min(2, "Test name is required").max(120, "Test name must be under 120 characters"),
    category: optionalText(60, "Category"),
    description: optionalText(1000, "Description"),
    preparation: optionalText(200, "Preparation"),
    price,
    isActive: z.boolean().optional(),
});

const updateDiagnosticTestZodSchema = createDiagnosticTestZodSchema.partial();

const recordCashZodSchema = z.object({
    note: z.string("Note must be text").trim().max(200, "Note must be under 200 characters").optional(),
});

const refundZodSchema = z.object({
    reason: z.string("Give a reason for the refund").trim().min(3, "Give a reason for the refund").max(300, "Reason must be under 300 characters"),
});

const testStatusZodSchema = z.object({
    status: z.enum(["ORDERED", "SAMPLE_COLLECTED"], "Status must be ORDERED or SAMPLE_COLLECTED (upload a report to mark it ready)"),
});

export const DiagnosticValidation = {
    createDiagnosticTestZodSchema,
    updateDiagnosticTestZodSchema,
    recordCashZodSchema,
    refundZodSchema,
    testStatusZodSchema,
};
