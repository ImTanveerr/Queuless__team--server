/* eslint-disable @typescript-eslint/no-explicit-any */
import status from "http-status";
import Stripe from "stripe";
import { PaymentMethod, PaymentStatus, Role } from "../../../generated/prisma/enums";
import { deleteFileFromCloudinary, getSignedPdfViewUrl, parseCloudinaryUrl, uploadPdfToCloudinary } from "../../config/cloudinary.config";
import { envVars } from "../../config/env";
import { stripe } from "../../config/stripe.config";
import AppError from "../../errorHelpers/AppError";
import { IRequestUser } from "../../interfaces/requestUser.interface";
import { prisma } from "../../lib/prisma";
import { formatLocalDateTime } from "../../utils/clinicTime";
import { fmtDate } from "../../utils/pdfDocument";
import { sendEmail } from "../../utils/email";
import { onPaidAfterCancellation, onPaymentFailed, onPaymentSucceeded } from "../notification/notification.events";
import { sendAppointmentConfirmationEmail } from "../appointment/appointment.notifications";
import { DiagnosticService } from "../diagnostic/diagnostic.service";
import { buildInvoicePdf, INVOICE_DESIGN } from "./payment.utils";


/**
 * Records a completed Stripe Checkout session: marks appointment + payment as paid, generates the
 * invoice and emails it. Shared by the webhook and by success-page verification; safe to call twice.
 */
const fulfillCheckoutSession = async (session: any, eventId: string | null) => {

    const appointmentId = session.metadata?.appointmentId;
    const paymentId = session.metadata?.paymentId;

    if (!appointmentId || !paymentId) {
        console.error("⚠️ Missing metadata in webhook event");
        return { message: "Missing metadata" };
    }

    // Verify appointment exists with related data
    const appointment = await prisma.appointment.findUnique({
        where: { id: appointmentId },
        include: {
            patient: true,
            doctor: true,
            payment: true
        }
    });

    if (!appointment) {
        console.error(`⚠️ Appointment ${appointmentId} not found. Payment may be for expired appointment.`);
        return { message: "Appointment not found" };
    }

    // The webhook and the success-page verification can both deliver the same checkout:
    // whichever arrives second must not regenerate the invoice or email the patient again.
    if (appointment.payment?.status === PaymentStatus.PAID) {
        return { message: "Payment already recorded" };
    }

    // Money arrived for an appointment that was already cancelled. Record the payment (no emails) so it
    // appears under "Needs refund" in the admin payments page.
    if (appointment.payment && appointment.status === "CANCELED" && session.payment_status === "paid") {
        await prisma.$transaction([
            prisma.payment.update({
                where: { id: appointment.payment.id },
                data: {
                    status: PaymentStatus.PAID,
                    method: PaymentMethod.CARD,
                    paidAt: new Date(),
                    paymentGatewayData: session,
                    ...(eventId ? { stripeEventId: eventId } : {}),
                },
            }),
            prisma.appointment.update({ where: { id: appointmentId }, data: { paymentStatus: PaymentStatus.PAID } }),
        ]);
        console.error(`⚠️ NEEDS REFUND: checkout ${session.id} was paid for cancelled appointment ${appointmentId}.`);
        await onPaidAfterCancellation(appointmentId);
        return { message: "Paid for a cancelled appointment — flagged for refund" };
    }

    // The payment record is gone. Don't crash the webhook; flag it loudly so staff can refund or rebook.
    if (!appointment.payment || appointment.status === "CANCELED") {
        console.error(
            `⚠️ NEEDS REFUND: checkout ${session.id} was paid for appointment ${appointmentId}, ` +
            `which is ${appointment.status}${appointment.payment ? "" : " and has no payment record"}.`,
        );
        return { message: "Paid for a cancelled appointment — needs manual refund" };
    }
    if (session.payment_status !== "paid") {
        // Checkout finished without money arriving yet: keep Stripe's record, change nothing else.
        await prisma.payment.update({
            where: { id: paymentId },
            data: { paymentGatewayData: session, ...(eventId ? { stripeEventId: eventId } : {}) },
        });
        console.log(`Payment ${session.payment_status} for appointment ${appointmentId}`);
        return { message: `Payment ${session.payment_status}` };
    }

    const paidAt = new Date();

    // Build and store the invoice BEFORE the database transaction: a slow PDF or Cloudinary upload
    // must never hold the transaction open (Prisma aborts it after 5s and the payment would be lost).
    let pdfBuffer: Buffer | null = null;
    let invoiceUrl: string | null = null;
    try {
        pdfBuffer = await buildInvoicePdf(appointmentId, {
            status: "PAID",
            paidAt,
            method: "CARD",
            reference: typeof session.payment_intent === "string" ? session.payment_intent : null,
        });
        const uploaded = await uploadPdfToCloudinary(pdfBuffer, "invoices", `invoice-${INVOICE_DESIGN}-${paymentId}`);
        invoiceUrl = uploaded.secure_url;
    } catch (pdfError) {
        // The payment is still recorded; the invoice is regenerated the first time it's viewed.
        console.error("❌ Error generating/uploading invoice PDF:", pdfError);
    }

    // Only an UNPAID row is flipped. When the webhook and the success page arrive at the same time,
    // exactly one of them records the payment and sends the emails.
    const recorded = await prisma.$transaction(async (tx) => {
        const result = await tx.payment.updateMany({
            where: { id: paymentId, status: PaymentStatus.UNPAID },
            data: {
                status: PaymentStatus.PAID,
                method: PaymentMethod.CARD,
                paidAt,
                paymentGatewayData: session,
                invoiceUrl,
                ...(eventId ? { stripeEventId: eventId } : {}),
            },
        });
        if (result.count === 0) return false;
        await tx.appointment.update({ where: { id: appointmentId }, data: { paymentStatus: PaymentStatus.PAID } });
        return true;
    });

    if (!recorded) {
        if (invoiceUrl) await deleteFileFromCloudinary(invoiceUrl).catch(() => undefined);
        return { message: "Payment already recorded" };
    }
    console.log(`✅ Payment recorded for appointment ${appointmentId}`);

    // Send invoice email to patient (outside transaction to avoid blocking payment update)
    if (pdfBuffer) {
        try {
            await sendEmail({
                to: appointment.patient.email,
                subject: `Payment Confirmation & Invoice - Appointment with ${appointment.doctor.name}`,
                templateName: "invoice",
                templateData: {
                    patientName: appointment.patient.name,
                    invoiceId: appointment.payment?.id || paymentId,
                    transactionId: appointment.payment?.transactionId || "",
                    paymentDate: fmtDate(paidAt),
                    doctorName: appointment.doctor.name,
                    appointmentDate: formatLocalDateTime(appointment.expectedTime),
                    amount: appointment.payment?.amount || 0,
                    // Cloudinary blocks direct PDF links on this account, so link to the app's viewer.
                    invoiceUrl: `${envVars.FRONTEND_URL}/api/invoices/${appointmentId}`
                },
                attachments: [
                    {
                        filename: `Invoice-${paymentId}.pdf`,
                        content: pdfBuffer,
                        contentType: 'application/pdf'
                    }
                ]
            });

            console.log(`✅ Invoice email sent to ${appointment.patient.email}`);
        } catch (emailError) {
            console.error("❌ Error sending invoice email:", emailError);
            // Log but don't fail the payment if email fails
        }
    }


    // Pay-now bookings get their token confirmation email once the payment is confirmed.
    await sendAppointmentConfirmationEmail(appointmentId);
    const wasPayNow = (appointment.payment.paymentGatewayData as { flow?: string } | null)?.flow === "PAY_NOW";
    await onPaymentSucceeded(appointmentId, "CARD", wasPayNow);

    return { message: "Payment paid" };
}

const handlerStripeWebhookEvent = async (event : Stripe.Event) =>{

    const existingPayment = await prisma.payment.findFirst({
        where:{
            stripeEventId : event.id
        }
    })

    const existingDiagnosticPayment = existingPayment ? null : await prisma.diagnosticPayment.findFirst({
        where: { stripeEventId: event.id },
        select: { id: true },
    })

    if(existingPayment || existingDiagnosticPayment){
        console.log(`Event ${event.id} already processed. Skipping`);
        return {message : `Event ${event.id} already processed. Skipping`}
    }

    switch(event.type){
        case "checkout.session.completed": {
            // Diagnostic test payments carry their own metadata; everything else is an appointment.
            if (event.data.object.metadata?.kind === "DIAGNOSTIC") {
                await DiagnosticService.fulfillCheckout(event.data.object, event.id);
                break;
            }
            await fulfillCheckoutSession(event.data.object, event.id);
            break;
        }

        case "checkout.session.expired" : {
                const session = event.data.object

                console.log(`Checkout session ${session.id} expired. Marking associated payment as failed.`);
                break;

        }
        case "payment_intent.payment_failed" : {
            const paymentIntent = event.data.object as Stripe.PaymentIntent;
            console.log(`Payment intent ${paymentIntent.id} failed.`);
            // The appointment id lives on the checkout session, not on the payment intent.
            try {
                const sessions = await stripe.checkout.sessions.list({ payment_intent: paymentIntent.id, limit: 1 });
                const appointmentId = sessions.data[0]?.metadata?.appointmentId;
                if (appointmentId) await onPaymentFailed(appointmentId, paymentIntent.last_payment_error?.message);
            } catch (error) {
                console.error(`Couldn't look up the checkout for failed payment ${paymentIntent.id}:`, (error as Error).message);
            }
            break;
        }
        default :
            console.log(`Unhandled event type ${event.type}`);
    }

    return {message : `Webhook Event ${event.id} processed successfully`}
}

/**
 * Called by the payment success page. Asks Stripe directly whether the checkout was paid and records
 * it if so, so payments complete even when the webhook is delayed or not configured (e.g. local dev).
 * Only Stripe's answer is trusted, and the session must belong to the requesting patient.
 */
const verifyCheckoutSession = async (sessionId: string, user: IRequestUser) => {
    if (!sessionId?.startsWith("cs_")) {
        throw new AppError(status.BAD_REQUEST, "Invalid checkout session");
    }

    const session = await stripe.checkout.sessions.retrieve(sessionId);
    const appointmentId = session.metadata?.appointmentId;

    if (!appointmentId) {
        throw new AppError(status.BAD_REQUEST, "Checkout session is not linked to an appointment");
    }

    const appointment = await prisma.appointment.findFirst({
        where: { id: appointmentId, patient: { email: user.email } },
        select: { id: true },
    });

    if (!appointment) {
        throw new AppError(status.NOT_FOUND, "Appointment not found");
    }

    if (session.payment_status === "paid") {
        await fulfillCheckoutSession(session, null);
    }

    const updated = await prisma.appointment.findUniqueOrThrow({
        where: { id: appointmentId },
        select: {
            id: true,
            paymentStatus: true,
            tokenNumber: true,
            tokenCode: true,
            payment: { select: { amount: true, invoiceUrl: true, transactionId: true } },
            doctor: { select: { name: true } },
            sessionStart: true,
            sessionEnd: true,
            expectedTime: true,
        },
    });

    return { ...updated, checkoutStatus: session.payment_status };
}

/**
 * A short-lived link that opens the appointment's invoice PDF (stored on Cloudinary) in the browser.
 * Patients may view their own invoices; admins any. Invoices that were never stored on Cloudinary
 * (older payments, or a failed upload) are generated and uploaded now.
 */
const getInvoiceViewUrl = async (appointmentId: string, user: IRequestUser) => {
    const appointment = await prisma.appointment.findUnique({
        where: { id: appointmentId },
        include: { patient: true, doctor: true, payment: true },
    });

    const isAdmin = user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN;
    if (!appointment || (!isAdmin && appointment.patient.email !== user.email)) {
        throw new AppError(status.NOT_FOUND, "Invoice not found");
    }
    const payment = appointment.payment;
    if (!payment || payment.status === PaymentStatus.UNPAID) {
        throw new AppError(status.NOT_FOUND, "An invoice is available once the appointment is paid");
    }

    // Reuse the stored PDF only if it was made with the current design; otherwise rebuild it.
    const isCurrent = (url: string | null) =>
        !!url && !!parseCloudinaryUrl(url) && url.includes(`/invoice-${INVOICE_DESIGN}-`);
    let storedUrl = isCurrent(payment.invoiceUrl) ? payment.invoiceUrl! : null;

    if (!storedUrl) {
        const pdf = await buildInvoicePdf(appointmentId);
        const uploaded = await uploadPdfToCloudinary(pdf, "invoices", `invoice-${INVOICE_DESIGN}-${payment.id}`);
        storedUrl = uploaded.secure_url;
        await prisma.payment.update({ where: { id: payment.id }, data: { invoiceUrl: storedUrl } });
        if (payment.invoiceUrl && parseCloudinaryUrl(payment.invoiceUrl)) {
            await deleteFileFromCloudinary(payment.invoiceUrl).catch(() => undefined);
        }
    }

    const url = getSignedPdfViewUrl(storedUrl);
    if (!url) {
        throw new AppError(status.INTERNAL_SERVER_ERROR, "Couldn't open the invoice");
    }
    return { url };
}

export const PaymentService = {
    fulfillCheckoutSession,
    handlerStripeWebhookEvent,
    verifyCheckoutSession,
    getInvoiceViewUrl,
}