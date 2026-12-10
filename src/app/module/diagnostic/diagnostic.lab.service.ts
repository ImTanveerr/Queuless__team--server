import status from "http-status";
import Stripe from "stripe";
import { DiagnosticTestStatus, NotificationLevel, NotificationType, PaymentMethod, PaymentStatus, Role } from "../../../generated/prisma/enums";
import { deleteFileFromCloudinary, getStoredFileViewUrl } from "../../config/cloudinary.config";
import { stripe } from "../../config/stripe.config";
import AppError from "../../errorHelpers/AppError";
import { IRequestUser } from "../../interfaces/requestUser.interface";
import { prisma } from "../../lib/prisma";
import { fmtMoney } from "../../utils/pdfDocument";
import { NotificationService } from "../notification/notification.service";
import { DiagnosticService } from "./diagnostic.service";
import { buildTestInvoicePdf, emailTestInvoice } from "./diagnostic.utils";

/*
 * After prescribing: the public price list, payments at the counter, refunds, invoices, and the
 * lab's progress on each test (sample collected → report uploaded).
 */

const PATIENT_PAGE = "/dashboard/diagnostics";
const isAdmin = (user: IRequestUser) => user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN;

const notifyPatient = (userId: string, title: string, message: string, level: NotificationLevel = NotificationLevel.INFO, type: NotificationType = NotificationType.DIAGNOSTIC) =>
    NotificationService.notify({ userId, type, level, title, message, link: PATIENT_PAGE });

// ---------------------------------------------------------------- public

/** GET /diagnostics/catalog: active tests and prices for the public price list (no sign-in). */
const getPublicCatalog = () =>
    prisma.diagnosticTest.findMany({
        where: { isActive: true },
        select: { id: true, name: true, category: true, description: true, preparation: true, price: true },
        orderBy: [{ category: "asc" }, { name: "asc" }],
    });

// ---------------------------------------------------------------- payments (admin)

const loadPayment = async (prescriptionId: string) => {
    const payment = await prisma.diagnosticPayment.findUnique({
        where: { prescriptionId },
        include: { patient: { select: { userId: true } } },
    });
    if (!payment) {
        throw new AppError(status.NOT_FOUND, "There's no payment for these tests");
    }
    return payment;
};

/** POST /diagnostics/orders/:prescriptionId/record-cash: the patient paid at the counter. */
const recordCashPayment = async (prescriptionId: string, admin: IRequestUser, note?: string) => {
    const payment = await loadPayment(prescriptionId);
    if (payment.status !== PaymentStatus.UNPAID) {
        throw new AppError(status.BAD_REQUEST, payment.status === PaymentStatus.PAID ? "These tests are already paid" : "This payment was refunded");
    }

    // Only an unpaid row is flipped, so a card payment arriving at the same moment can't be recorded twice.
    const result = await prisma.diagnosticPayment.updateMany({
        where: { id: payment.id, status: PaymentStatus.UNPAID },
        data: {
            status: PaymentStatus.PAID,
            method: PaymentMethod.CASH,
            paidAt: new Date(),
            paymentGatewayData: { flow: "CASH", recordedBy: admin.email, note: note?.trim() || null },
        },
    });
    if (result.count === 0) {
        throw new AppError(status.CONFLICT, "The payment changed while you were recording it. Refresh and check again.");
    }

    // A checkout the patient left open must not take a second payment.
    await DiagnosticService.expireCheckout(payment.stripeSessionId);
    await notifyPatient(payment.patient.userId, "Test payment received", `We received ${fmtMoney(payment.amount)} in cash for your tests.`, NotificationLevel.SUCCESS, NotificationType.PAYMENT);
    const emailed = await emailTestInvoice(prescriptionId);
    return { emailed };
};

/** POST /diagnostics/orders/:prescriptionId/refund: full refund (card through Stripe, cash at the counter). */
const refundPayment = async (prescriptionId: string, admin: IRequestUser, reason: string) => {
    const payment = await loadPayment(prescriptionId);
    if (payment.status !== PaymentStatus.PAID) {
        throw new AppError(status.BAD_REQUEST, payment.status === PaymentStatus.REFUNDED ? "This payment is already refunded" : "Only paid tests can be refunded");
    }

    let stripeRefundId: string | null = null;
    if (payment.method === PaymentMethod.CARD) {
        const gateway = payment.paymentGatewayData as { payment_intent?: unknown } | null;
        let paymentIntentId = typeof gateway?.payment_intent === "string" ? gateway.payment_intent : null;
        if (!paymentIntentId && payment.stripeSessionId) {
            const checkout = await stripe.checkout.sessions.retrieve(payment.stripeSessionId);
            paymentIntentId = typeof checkout.payment_intent === "string" ? checkout.payment_intent : checkout.payment_intent?.id ?? null;
        }
        if (!paymentIntentId) {
            throw new AppError(status.BAD_REQUEST, "Couldn't find the Stripe charge for this payment. Refund it in the Stripe dashboard.");
        }
        try {
            // The idempotency key makes a double click (or a retry) refund only once.
            const refund = await stripe.refunds.create(
                {
                    payment_intent: paymentIntentId,
                    reason: "requested_by_customer",
                    metadata: { diagnosticPaymentId: payment.id, prescriptionId, refundedBy: admin.email },
                },
                { idempotencyKey: `test-refund-${payment.id}` },
            );
            stripeRefundId = refund.id;
        } catch (error) {
            const stripeError = error as Stripe.errors.StripeError;
            if (stripeError?.code !== "charge_already_refunded") {
                throw new AppError(status.BAD_GATEWAY, `Stripe couldn't refund the payment: ${stripeError?.message ?? "unknown error"}`);
            }
            // Already refunded in Stripe (e.g. from the dashboard): record it below.
        }
    }

    await prisma.diagnosticPayment.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.REFUNDED, refundedAt: new Date(), refundReason: reason.trim(), stripeRefundId },
    });

    await notifyPatient(
        payment.patient.userId,
        "Test payment refunded",
        `${fmtMoney(payment.amount)} for your tests was refunded${payment.method === PaymentMethod.CARD ? " to your card" : ""}.`,
        NotificationLevel.INFO,
        NotificationType.REFUND,
    );
    const emailed = await emailTestInvoice(prescriptionId);
    return { emailed };
};

/** GET /diagnostics/orders/:prescriptionId/invoice: the invoice PDF (the patient's own, or any for admins). */
const getInvoicePdf = async (prescriptionId: string, user: IRequestUser) => {
    const prescription = await prisma.prescription.findUnique({
        where: { id: prescriptionId },
        select: { patient: { select: { email: true } } },
    });
    if (!prescription || (!isAdmin(user) && prescription.patient.email !== user.email)) {
        throw new AppError(status.NOT_FOUND, "Invoice not found");
    }
    return buildTestInvoicePdf(prescriptionId);
};

/** POST /diagnostics/orders/:prescriptionId/resend-invoice */
const resendInvoice = async (prescriptionId: string) => {
    const payment = await loadPayment(prescriptionId);
    if (payment.status === PaymentStatus.UNPAID) {
        throw new AppError(status.BAD_REQUEST, "The tests aren't paid yet, so there's no invoice to send");
    }
    if (!(await emailTestInvoice(prescriptionId))) {
        throw new AppError(status.BAD_GATEWAY, "Couldn't send the email right now. Please try again.");
    }
    return null;
};

// ---------------------------------------------------------------- lab progress (admin)

const loadOrderedTest = async (testId: string) => {
    const test = await prisma.prescriptionTest.findUnique({
        where: { id: testId },
        include: {
            prescription: {
                select: {
                    id: true,
                    patientId: true,
                    doctorId: true,
                    patient: { select: { userId: true, email: true } },
                    diagnosticPayment: { select: { status: true } },
                },
            },
        },
    });
    if (!test) {
        throw new AppError(status.NOT_FOUND, "Test not found");
    }
    return test;
};

/** Labs work on paid tests. Older free-text tests (no price) are paid at the lab, so they're allowed. */
const assertPaid = (test: Awaited<ReturnType<typeof loadOrderedTest>>) => {
    if (test.price === null) return;
    const paymentStatus = test.prescription.diagnosticPayment?.status;
    if (paymentStatus === PaymentStatus.REFUNDED) {
        throw new AppError(status.BAD_REQUEST, "These tests were refunded, so they can't be processed.");
    }
    if (paymentStatus !== PaymentStatus.PAID) {
        throw new AppError(status.BAD_REQUEST, "The tests aren't paid yet. Record the payment first.");
    }
};

/** PATCH /diagnostics/ordered-tests/:testId/status: mark the sample collected, or undo it. */
const setTestStatus = async (testId: string, next: "ORDERED" | "SAMPLE_COLLECTED") => {
    const test = await loadOrderedTest(testId);
    if (test.status === DiagnosticTestStatus.REPORT_READY) {
        throw new AppError(status.BAD_REQUEST, "This test already has a report. Remove the report first.");
    }
    if (next === DiagnosticTestStatus.SAMPLE_COLLECTED) assertPaid(test);
    if (test.status === next) return test;

    const updated = await prisma.prescriptionTest.update({
        where: { id: testId },
        data: { status: next, sampleCollectedAt: next === DiagnosticTestStatus.SAMPLE_COLLECTED ? new Date() : null },
    });
    if (next === DiagnosticTestStatus.SAMPLE_COLLECTED) {
        await notifyPatient(test.prescription.patient.userId, "Sample collected", `Your sample for ${test.name} was collected. We'll let you know when the report is ready.`);
    }
    return updated;
};

/** POST /diagnostics/ordered-tests/:testId/report: attach the lab report (replaces an earlier one). */
const uploadReport = async (testId: string, file: { path: string; originalname: string } | undefined) => {
    if (!file) {
        throw new AppError(status.BAD_REQUEST, "Choose the report file to upload");
    }
    try {
        const test = await loadOrderedTest(testId);
        assertPaid(test);

        const now = new Date();
        const updated = await prisma.prescriptionTest.update({
            where: { id: testId },
            data: {
                status: DiagnosticTestStatus.REPORT_READY,
                reportUrl: file.path,
                reportName: file.originalname || `${test.name} report`,
                reportReadyAt: now,
                sampleCollectedAt: test.sampleCollectedAt ?? now,
            },
        });

        if (test.reportUrl && test.reportUrl !== file.path) {
            await deleteFileFromCloudinary(test.reportUrl).catch(() => undefined);
        }
        await notifyPatient(test.prescription.patient.userId, "Test report ready", `Your ${test.name} report is ready to view.`, NotificationLevel.SUCCESS);
        return updated;
    } catch (error) {
        // Don't leave the uploaded file behind when it couldn't be attached.
        await deleteFileFromCloudinary(file.path).catch(() => undefined);
        throw error;
    }
};

/** DELETE /diagnostics/ordered-tests/:testId/report: remove a wrong report (the test goes back to "sample collected"). */
const removeReport = async (testId: string) => {
    const test = await loadOrderedTest(testId);
    if (!test.reportUrl) {
        throw new AppError(status.BAD_REQUEST, "This test has no report");
    }
    const updated = await prisma.prescriptionTest.update({
        where: { id: testId },
        data: { status: DiagnosticTestStatus.SAMPLE_COLLECTED, reportUrl: null, reportName: null, reportReadyAt: null },
    });
    await deleteFileFromCloudinary(test.reportUrl).catch(() => undefined);
    return updated;
};

/**
 * GET /diagnostics/ordered-tests/:testId/report/view: a short-lived link to the report. Allowed: the
 * patient, admins, and doctors who have seen the patient. Anyone else gets "not found".
 */
const getReportViewUrl = async (testId: string, user: IRequestUser) => {
    const test = await loadOrderedTest(testId);

    let allowed = isAdmin(user);
    if (!allowed && user.role === Role.PATIENT) {
        allowed = test.prescription.patient.email === user.email;
    }
    if (!allowed && user.role === Role.DOCTOR) {
        allowed = (await prisma.appointment.count({
            where: { patientId: test.prescription.patientId, doctor: { email: user.email } },
        })) > 0;
    }
    if (!allowed || !test.reportUrl) {
        throw new AppError(status.NOT_FOUND, "Report not found");
    }

    const url = getStoredFileViewUrl(test.reportUrl);
    if (!url) {
        throw new AppError(status.NOT_FOUND, "This report's file can't be opened");
    }
    return { url };
};

export const DiagnosticLabService = {
    getPublicCatalog,
    recordCashPayment,
    refundPayment,
    getInvoicePdf,
    resendInvoice,
    setTestStatus,
    uploadReport,
    removeReport,
    getReportViewUrl,
};
