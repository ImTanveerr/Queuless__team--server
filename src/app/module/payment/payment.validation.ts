import z from "zod";

const refundPaymentZodSchema = z.object({
    reason: z.string("Reason must be text").trim().max(300, "Keep the reason under 300 characters").optional(),
    cancelAppointment: z.boolean("cancelAppointment must be true or false").optional(),
}).strict();

const recordCashPaymentZodSchema = z.object({
    note: z.string("Note must be text").trim().max(300, "Keep the note under 300 characters").optional(),
}).strict();

export const PaymentValidation = {
    refundPaymentZodSchema,
    recordCashPaymentZodSchema,
};
