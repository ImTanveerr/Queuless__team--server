import { PaymentStatus } from "../../../generated/prisma/enums";
import { envVars } from "../../config/env";
import { prisma } from "../../lib/prisma";
import { formatLocalDateTime, formatLocalTime } from "../../utils/appointmentToken";
import { sendEmail } from "../../utils/email";
import { buildInvoicePdf } from "../payment/payment.utils";

const loadAppointment = (appointmentId: string) =>
    prisma.appointment.findUnique({
        where: { id: appointmentId },
        include: { patient: true, doctor: true, payment: true },
    });

/**
 * Emails the patient their visit token and appointment details.
 * Unpaid (pay-later) bookings also get an UNPAID invoice PDF attached; paid bookings already
 * receive the paid invoice from the payment flow.
 * Never throws: a mail-server problem must not undo a booking or a payment.
 */
export const sendAppointmentConfirmationEmail = async (appointmentId: string) => {
    try {
        const appointment = await loadAppointment(appointmentId);
        if (!appointment || !appointment.tokenNumber) return;

        const isPaid = appointment.paymentStatus === PaymentStatus.PAID;

        let invoicePdf: Buffer | null = null;
        if (!isPaid && appointment.payment) {
            try {
                invoicePdf = await buildInvoicePdf(appointmentId, { status: "UNPAID" });
            } catch (pdfError) {
                // Still send the token email, just without the invoice.
                console.error(`Failed to generate invoice for appointment ${appointmentId}:`, pdfError);
            }
        }

        await sendEmail({
            to: appointment.patient.email,
            subject: `Appointment confirmed — serial #${appointment.tokenNumber}, expected at ${formatLocalDateTime(appointment.expectedTime)}`,
            templateName: "appointmentConfirmation",
            templateData: {
                patientName: appointment.patient.name,
                doctorName: appointment.doctor.name,
                doctorDesignation: appointment.doctor.designation,
                tokenNumber: appointment.tokenNumber,
                tokenCode: appointment.tokenCode,
                appointmentTime: formatLocalDateTime(appointment.expectedTime),
                startTime: formatLocalTime(appointment.expectedTime),
                sessionTime: `${formatLocalTime(appointment.sessionStart)} – ${formatLocalTime(appointment.sessionEnd)}`,
                isPaid,
                hasInvoice: !!invoicePdf,
                amount: appointment.payment?.amount ?? appointment.doctor.appointmentFee,
                appointmentsUrl: `${envVars.FRONTEND_URL}/dashboard/my-appointments`,
            },
            attachments: invoicePdf
                ? [{ filename: `Invoice-${appointment.payment!.id}.pdf`, content: invoicePdf, contentType: "application/pdf" }]
                : undefined,
        });
    } catch (error) {
        console.error(`Failed to send confirmation email for appointment ${appointmentId}:`, error);
    }
};

/** Tells the patient their appointment was cancelled by the doctor, an admin, or the system. */
export const sendAppointmentCancelledEmail = async (appointmentId: string, cancelledBy: string) => {
    try {
        const appointment = await loadAppointment(appointmentId);
        if (!appointment) return;

        await sendEmail({
            to: appointment.patient.email,
            subject: `Your appointment with ${appointment.doctor.name} was cancelled`,
            templateName: "appointmentCancelled",
            templateData: {
                patientName: appointment.patient.name,
                doctorName: appointment.doctor.name,
                appointmentTime: formatLocalDateTime(appointment.expectedTime),
                // The serial is released on cancellation; the token code still carries it.
                tokenNumber: appointment.tokenNumber ?? Number(appointment.tokenCode?.split("-").pop()),
                tokenCode: appointment.tokenCode,
                cancelledBy,
                wasPaid: appointment.paymentStatus === PaymentStatus.PAID,
                bookUrl: `${envVars.FRONTEND_URL}/consultation`,
            },
        });
    } catch (error) {
        console.error(`Failed to send cancellation email for appointment ${appointmentId}:`, error);
    }
};
