import status from "http-status";
import { PaymentStatus } from "../../../generated/prisma/enums";
import { envVars } from "../../config/env";
import AppError from "../../errorHelpers/AppError";
import { prisma } from "../../lib/prisma";
import { sendEmail } from "../../utils/email";
import { clinicInfo, documentNumber, fmtDate, fmtMoney } from "../../utils/pdfDocument";
import { generateInvoicePdf, InvoiceStatus } from "../payment/payment.utils";

const PATIENT_PAGE = "/dashboard/diagnostics";

/** "Dr. Akram Hossain": doctor names are stored without the title (but tolerate ones that have it). */
export const drName = (name: string) => (/^dr\.?\s/i.test(name) ? name : `Dr. ${name}`);

/** Readable number for a test invoice, e.g. TINV-20261210-3F9A1C. */
export const testInvoiceNumber = (createdAt: Date, paymentId: string) => documentNumber("TINV", createdAt, paymentId);

const cardReference = (gatewayData: unknown) => {
    const intent = (gatewayData as { payment_intent?: unknown } | null)?.payment_intent;
    return typeof intent === "string" ? intent : null;
};

interface TestInvoiceOverrides {
    /** Use when the payment is being recorded in the same step (the database still says UNPAID). */
    status?: InvoiceStatus;
    paidAt?: Date;
    method?: "CARD" | "CASH";
}

/** Renders the invoice for one prescription's tests (one line per priced test) as a PDF. */
export const buildTestInvoicePdf = async (prescriptionId: string, overrides: TestInvoiceOverrides = {}) => {
    const prescription = await prisma.prescription.findUnique({
        where: { id: prescriptionId },
        include: {
            patient: true,
            doctor: { include: { specialties: { include: { specialty: { select: { title: true } } } } } },
            tests: { orderBy: { sortOrder: "asc" } },
            diagnosticPayment: true,
        },
    });
    const payment = prescription?.diagnosticPayment;
    if (!prescription || !payment) {
        throw new AppError(status.NOT_FOUND, "There's no payment for these tests");
    }

    const invoiceStatus: InvoiceStatus = overrides.status ?? (payment.status as InvoiceStatus);
    const method = overrides.method ?? payment.method;
    const priced = prescription.tests.filter((t) => t.price !== null);
    const invoiceNumber = testInvoiceNumber(payment.createdAt, payment.id);

    const notes =
        invoiceStatus === "UNPAID"
            ? [
                `Pay online from your ${clinicInfo.name} dashboard (Diagnostic Tests) or at the lab counter.`,
                "Samples are collected once the tests are paid.",
            ]
            : invoiceStatus === "PAID"
                ? [
                    "This invoice confirms payment in full for the tests listed above. Show it, or your prescription, at the lab.",
                    "Follow the preparation notes for each test (for example fasting) before your sample is taken.",
                ]
                : [
                    `The full amount was refunded${payment.refundedAt ? ` on ${fmtDate(payment.refundedAt)}` : ""}${payment.refundReason ? `. Reason: ${payment.refundReason}` : ""}.`,
                    method === "CASH" ? "The refund was paid back in cash at the clinic." : "Card refunds usually appear on your statement within 5–10 business days.",
                ];

    const pdf = await generateInvoicePdf({
        invoiceNumber,
        issueDate: payment.createdAt,
        status: invoiceStatus,
        patient: {
            id: prescription.patient.id,
            name: prescription.patient.name,
            email: prescription.patient.email,
            phone: prescription.patient.contactNumber,
            address: prescription.patient.address,
        },
        doctor: {
            name: drName(prescription.doctor.name),
            designation: prescription.doctor.designation,
            qualification: prescription.doctor.qualification,
            specialties: prescription.doctor.specialties.map((s) => s.specialty.title),
            workplace: prescription.doctor.currentWorkingPlace,
        },
        doctorHeading: "Prescribed by",
        items: priced.map((test) => ({
            title: test.name,
            details: [test.notes && `Note: ${test.notes}`, `Prescribed ${fmtDate(prescription.createdAt)}`].filter(Boolean).join("\n"),
            amount: test.price!,
        })),
        notes,
        amount: payment.amount,
        transactionId: payment.transactionId,
        method,
        paidAt: overrides.paidAt ?? payment.paidAt,
        reference: method === "CARD" ? cardReference(payment.paymentGatewayData) : null,
        refundedAt: payment.refundedAt,
        refundReason: payment.refundReason,
    });

    return { pdf, invoiceNumber, fileName: `Test-Invoice-${invoiceNumber}.pdf` };
};

/**
 * Emails the patient their test invoice (after paying, or after a refund). Best effort: a mail
 * problem is logged and reported back, never thrown.
 */
export const emailTestInvoice = async (prescriptionId: string): Promise<boolean> => {
    try {
        const prescription = await prisma.prescription.findUniqueOrThrow({
            where: { id: prescriptionId },
            include: {
                patient: { select: { name: true, email: true } },
                doctor: { select: { name: true } },
                tests: { orderBy: { sortOrder: "asc" }, where: { price: { not: null } }, select: { name: true, price: true } },
                diagnosticPayment: true,
            },
        });
        const payment = prescription.diagnosticPayment;
        if (!payment || payment.status === PaymentStatus.UNPAID) return false;

        const { pdf, invoiceNumber, fileName } = await buildTestInvoicePdf(prescriptionId);
        const refunded = payment.status === PaymentStatus.REFUNDED;

        await sendEmail({
            to: prescription.patient.email,
            subject: refunded
                ? `Refund for your tests: ${fmtMoney(payment.amount)} (${invoiceNumber})`
                : `Payment received for your tests: ${fmtMoney(payment.amount)} (${invoiceNumber})`,
            templateName: "testInvoice",
            templateData: {
                appName: clinicInfo.name,
                patientName: prescription.patient.name,
                doctorName: drName(prescription.doctor.name),
                refunded,
                invoiceNumber,
                tests: prescription.tests.map((t) => ({ name: t.name, price: fmtMoney(t.price ?? 0) })),
                total: fmtMoney(payment.amount),
                method: payment.method === "CASH" ? "Cash" : "Card",
                date: fmtDate((refunded ? payment.refundedAt : payment.paidAt) ?? new Date()),
                refundReason: payment.refundReason,
                pageUrl: `${envVars.FRONTEND_URL}${PATIENT_PAGE}`,
                supportEmail: clinicInfo.email,
            },
            attachments: [{ filename: fileName, content: pdf, contentType: "application/pdf" }],
        });
        return true;
    } catch (error) {
        console.error(`Couldn't email the test invoice for prescription ${prescriptionId}:`, (error as Error).message);
        return false;
    }
};
