import { AppointmentStatus, NotificationLevel, NotificationType, PaymentStatus } from "../../../generated/prisma/enums";
import { prisma } from "../../lib/prisma";
import { APP_TIME_ZONE, clinicDateTime, localDateKey } from "../../utils/clinicTime";
import { INotificationInput, NotificationService } from "./notification.service";

/*
 * Domain events → in-app notifications. Every function here is best-effort and never throws, so it
 * can be awaited from any flow (booking, payment webhook, cron) without risking that flow.
 */

const LINKS = {
    patientAppointments: "/dashboard/my-appointments",
    patientPrescriptions: "/dashboard/my-prescriptions",
    patientBook: "/consultation",
    doctorQueue: "/doctor/dashboard/patient-queue",
    doctorAppointments: "/doctor/dashboard/appointments",
    doctorReviews: "/doctor/dashboard/my-reviews",
    adminPayments: "/admin/dashboard/payments-management",
    adminAppointments: "/admin/dashboard/appointments-management",
};

/** "Wed, 9 Dec · 6:40 PM" in clinic time. */
const when = (date: Date) => {
    const day = new Intl.DateTimeFormat("en-GB", { timeZone: APP_TIME_ZONE, weekday: "short", day: "numeric", month: "short" }).format(date);
    const time = new Intl.DateTimeFormat("en-US", { timeZone: APP_TIME_ZONE, hour: "numeric", minute: "2-digit" }).format(date);
    return `${day} · ${time}`;
};
const timeOnly = (date: Date) =>
    new Intl.DateTimeFormat("en-US", { timeZone: APP_TIME_ZONE, hour: "numeric", minute: "2-digit" }).format(date);

/** "Dr. Akram Hossain" — doctor names are stored without the title (but tolerate ones that have it). */
const dr = (name: string) => (/^dr\.?\s/i.test(name) ? name : `Dr. ${name}`);

const money = (amount: number) => `BDT ${amount.toLocaleString("en-US")}`;

/** Serial survives cancellation in tokenCode ("…-07"), so use it when tokenNumber was cleared. */
const serialOf = (a: { tokenNumber: number | null; tokenCode: string | null }) => {
    if (a.tokenNumber) return a.tokenNumber;
    const fromCode = Number(a.tokenCode?.split("-").pop());
    return Number.isFinite(fromCode) && fromCode > 0 ? fromCode : null;
};
const serialLabel = (a: { tokenNumber: number | null; tokenCode: string | null }) => {
    const serial = serialOf(a);
    return serial ? `serial #${serial}` : "your appointment";
};

const loadAppointment = (appointmentId: string) =>
    prisma.appointment.findUnique({
        where: { id: appointmentId },
        select: {
            id: true,
            status: true,
            paymentStatus: true,
            tokenNumber: true,
            tokenCode: true,
            expectedTime: true,
            patient: { select: { userId: true, name: true, contactNumber: true } },
            doctor: { select: { userId: true, name: true, appointmentFee: true } },
            payment: { select: { amount: true, paymentGatewayData: true } },
        },
    });
type LoadedAppointment = NonNullable<Awaited<ReturnType<typeof loadAppointment>>>;

const isPayNow = (a: LoadedAppointment) =>
    (a.payment?.paymentGatewayData as { flow?: string } | null)?.flow === "PAY_NOW";

/** Runs an event handler without ever throwing. */
const safely = async (label: string, run: () => Promise<unknown>) => {
    try {
        await run();
    } catch (error) {
        console.error(`Notification event "${label}" failed:`, (error as Error).message);
    }
};

const doctorNewBooking = (a: LoadedAppointment): INotificationInput => ({
    userId: a.doctor.userId,
    type: NotificationType.BOOKING,
    level: NotificationLevel.INFO,
    title: `New booking — ${serialLabel(a)}`,
    message: `${a.patient.name} booked ${serialLabel(a)} for ${when(a.expectedTime)}.`,
    link: LINKS.doctorQueue,
});

// ================================================================== booking

/** A booking was created. Pay-later bookings are confirmed now; pay-now ones wait for payment. */
export const onAppointmentBooked = (appointmentId: string, flow: "PAY_NOW" | "PAY_LATER") =>
    safely("appointment booked", async () => {
        const a = await loadAppointment(appointmentId);
        if (!a) return;
        const fee = money(a.payment?.amount ?? a.doctor.appointmentFee);

        if (flow === "PAY_LATER") {
            await NotificationService.notify([
                {
                    userId: a.patient.userId,
                    type: NotificationType.BOOKING,
                    level: NotificationLevel.SUCCESS,
                    title: `Booked — ${serialLabel(a)} with ${dr(a.doctor.name)}`,
                    message: `You're expected around ${when(a.expectedTime)}. Please pay ${fee} before your visit.`,
                    link: LINKS.patientAppointments,
                },
                doctorNewBooking(a),
            ]);
        } else {
            // The doctor is told once the payment goes through (abandoned checkouts are released).
            await NotificationService.notify({
                userId: a.patient.userId,
                type: NotificationType.BOOKING,
                level: NotificationLevel.INFO,
                title: `${serialOf(a) ? `Serial #${serialOf(a)}` : "Your serial"} reserved — complete payment`,
                message: `Pay ${fee} within 30 minutes to confirm your visit with ${dr(a.doctor.name)} on ${when(a.expectedTime)}.`,
                link: LINKS.patientAppointments,
            });
        }
    });

/** A booking request was rejected (session full, slot taken, outside the booking window, …). */
export const onBookingFailed = (userId: string | undefined, reason: string) =>
    safely("booking failed", async () => {
        if (!userId) return;
        await NotificationService.notify({
            userId,
            type: NotificationType.BOOKING,
            level: NotificationLevel.ERROR,
            title: "Booking failed",
            message: reason || "We couldn't book that appointment. Please choose another session.",
            link: LINKS.patientBook,
        });
    });

// ================================================================== payments

/** Payment recorded (card via Stripe, or cash at the counter). */
export const onPaymentSucceeded = (appointmentId: string, method: "CARD" | "CASH", wasPayNow: boolean) =>
    safely("payment succeeded", async () => {
        const a = await loadAppointment(appointmentId);
        if (!a) return;
        const amount = money(a.payment?.amount ?? a.doctor.appointmentFee);

        const rows: INotificationInput[] = [
            {
                userId: a.patient.userId,
                type: NotificationType.PAYMENT,
                level: NotificationLevel.SUCCESS,
                title: `Payment received — ${amount}`,
                message: `Your ${serialLabel(a)} with ${dr(a.doctor.name)} on ${when(a.expectedTime)} is confirmed. The invoice was emailed to you.`,
                link: LINKS.patientAppointments,
            },
        ];
        // Pay-now bookings reach the doctor only once they're paid.
        if (wasPayNow) rows.push(doctorNewBooking(a));
        await NotificationService.notify(rows);

        if (method === "CARD") {
            await NotificationService.notifyAdmins({
                type: NotificationType.PAYMENT,
                level: NotificationLevel.SUCCESS,
                title: `Card payment — ${amount}`,
                message: `${a.patient.name} paid for ${serialLabel(a)} with ${dr(a.doctor.name)} (${when(a.expectedTime)}).`,
                link: LINKS.adminPayments,
            });
        }
    });

/** Stripe declined the card. */
export const onPaymentFailed = (appointmentId: string, reason?: string) =>
    safely("payment failed", async () => {
        const a = await loadAppointment(appointmentId);
        if (!a || a.status === AppointmentStatus.CANCELED || a.paymentStatus === PaymentStatus.PAID) return;
        await NotificationService.notify({
            userId: a.patient.userId,
            type: NotificationType.PAYMENT,
            level: NotificationLevel.ERROR,
            title: "Payment failed",
            message: `${reason ? `${reason} ` : ""}Your ${serialLabel(a)} with ${dr(a.doctor.name)} isn't paid yet — try again from My appointments${isPayNow(a) ? " within 30 minutes to keep it" : ""}.`,
            link: LINKS.patientAppointments,
        });
    });

/** Money arrived for an appointment that was already cancelled — staff must refund it. */
export const onPaidAfterCancellation = (appointmentId: string) =>
    safely("paid after cancellation", async () => {
        const a = await loadAppointment(appointmentId);
        if (!a) return;
        await NotificationService.notifyAdmins({
            type: NotificationType.REFUND,
            level: NotificationLevel.WARNING,
            title: "Refund needed",
            message: `${a.patient.name} paid ${money(a.payment?.amount ?? a.doctor.appointmentFee)} for a cancelled appointment with ${dr(a.doctor.name)}.`,
            link: LINKS.adminPayments,
        });
    });

/** Payment refunded (by an admin here, or detected from the Stripe dashboard). */
export const onRefunded = (appointmentId: string, amount: number, isCard: boolean, reason?: string | null) =>
    safely("refunded", async () => {
        const a = await loadAppointment(appointmentId);
        if (!a) return;
        await NotificationService.notify({
            userId: a.patient.userId,
            type: NotificationType.REFUND,
            level: NotificationLevel.INFO,
            title: `Refund issued — ${money(amount)}`,
            message:
                `Your payment for the appointment with ${dr(a.doctor.name)} (${when(a.expectedTime)}) was refunded` +
                (isCard ? " to your card. It can take 5–10 business days to appear." : ". Please collect it at the clinic counter.") +
                (reason ? ` Reason: ${reason}` : ""),
            link: LINKS.patientAppointments,
        });
    });

// ================================================================== cancellations & visit status

type CancelledBy = "PATIENT" | "DOCTOR" | "ADMIN";

export const onAppointmentCancelled = (appointmentId: string, by: CancelledBy) =>
    safely("appointment cancelled", async () => {
        const a = await loadAppointment(appointmentId);
        if (!a) return;
        const wasPaid = a.paymentStatus === PaymentStatus.PAID;
        const byText = by === "PATIENT" ? "the patient" : by === "DOCTOR" ? "the doctor" : "the clinic";
        const rows: INotificationInput[] = [];

        if (by !== "PATIENT") {
            rows.push({
                userId: a.patient.userId,
                type: NotificationType.CANCELLATION,
                level: NotificationLevel.WARNING,
                title: `Appointment cancelled by ${byText}`,
                message:
                    `Your ${serialLabel(a)} with ${dr(a.doctor.name)} on ${when(a.expectedTime)} was cancelled.` +
                    (wasPaid ? " Your payment will be refunded." : " You can book another session any time."),
                link: LINKS.patientAppointments,
            });
        } else {
            rows.push({
                userId: a.patient.userId,
                type: NotificationType.CANCELLATION,
                level: NotificationLevel.INFO,
                title: "You cancelled an appointment",
                message: `Your ${serialLabel(a)} with ${dr(a.doctor.name)} on ${when(a.expectedTime)} is cancelled.${wasPaid ? " The clinic will refund your payment." : ""}`,
                link: LINKS.patientAppointments,
            });
        }
        if (by !== "DOCTOR") {
            rows.push({
                userId: a.doctor.userId,
                type: NotificationType.CANCELLATION,
                level: NotificationLevel.INFO,
                title: `Cancelled — ${serialLabel(a)}`,
                message: `${a.patient.name}'s visit on ${when(a.expectedTime)} was cancelled by ${by === "PATIENT" ? "the patient" : "the clinic"}.`,
                link: LINKS.doctorAppointments,
            });
        }
        await NotificationService.notify(rows);

        if (wasPaid) {
            await NotificationService.notifyAdmins({
                type: NotificationType.REFUND,
                level: NotificationLevel.WARNING,
                title: "Refund needed",
                message: `A paid appointment (${a.patient.name} with ${dr(a.doctor.name)}, ${when(a.expectedTime)}) was cancelled by ${byText}.`,
                link: LINKS.adminPayments,
            });
        }
    });

/** The unpaid-booking cleanup job released these appointments. */
export const onUnpaidAppointmentsReleased = (appointmentIds: string[], payNowIds: Set<string>) =>
    safely("unpaid released", async () => {
        if (!appointmentIds.length) return;
        const appointments = await prisma.appointment.findMany({
            where: { id: { in: appointmentIds } },
            select: {
                id: true,
                tokenNumber: true,
                tokenCode: true,
                expectedTime: true,
                patient: { select: { userId: true, name: true } },
                doctor: { select: { userId: true, name: true } },
            },
        });
        const rows: INotificationInput[] = [];
        for (const a of appointments) {
            const payNow = payNowIds.has(a.id);
            rows.push({
                userId: a.patient.userId,
                type: NotificationType.CANCELLATION,
                level: NotificationLevel.ERROR,
                title: payNow ? "Payment not completed — serial released" : "Unpaid appointment cancelled",
                message: payNow
                    ? `We didn't receive payment within 30 minutes, so ${serialLabel(a)} with ${dr(a.doctor.name)} was released. You can book again.`
                    : `Your ${serialLabel(a)} with ${dr(a.doctor.name)} (${when(a.expectedTime)}) wasn't paid before the visit time and was cancelled.`,
                link: LINKS.patientBook,
            });
            // Doctors never heard about abandoned pay-now checkouts, so only pay-later releases concern them.
            if (!payNow) {
                rows.push({
                    userId: a.doctor.userId,
                    type: NotificationType.CANCELLATION,
                    level: NotificationLevel.INFO,
                    title: `Cancelled (unpaid) — ${serialLabel(a)}`,
                    message: `${a.patient.name}'s visit on ${when(a.expectedTime)} was cancelled because it wasn't paid.`,
                    link: LINKS.doctorAppointments,
                });
            }
        }
        await NotificationService.notify(rows);
    });

/** Doctor (or admin) moved the visit forward. */
export const onVisitStatusChanged = (appointmentId: string, newStatus: AppointmentStatus) =>
    safely("visit status", async () => {
        if (newStatus !== AppointmentStatus.INPROGRESS && newStatus !== AppointmentStatus.COMPLETED) return;
        const a = await loadAppointment(appointmentId);
        if (!a) return;
        await NotificationService.notify(
            newStatus === AppointmentStatus.INPROGRESS
                ? {
                      userId: a.patient.userId,
                      type: NotificationType.VISIT,
                      level: NotificationLevel.SUCCESS,
                      title: `It's your turn — ${serialLabel(a)}`,
                      message: `${dr(a.doctor.name)} is ready to see you now. Please go in.`,
                      link: LINKS.patientAppointments,
                      sms: {
                          to: a.patient.contactNumber,
                          text: `It's your turn (${serialLabel(a)}). ${dr(a.doctor.name)} is ready to see you now.`,
                      },
                  }
                : {
                      userId: a.patient.userId,
                      type: NotificationType.VISIT,
                      level: NotificationLevel.SUCCESS,
                      title: "Visit completed",
                      message: `Thanks for visiting ${dr(a.doctor.name)}. Your prescription will appear here when it's ready — you can also rate your visit.`,
                      link: LINKS.patientAppointments,
                  },
        );
    });

/** Patients with this many people (or fewer) ahead of them get one "almost your turn" alert. */
const QUEUE_ALERT_AHEAD = 2;

/**
 * The doctor called or finished a patient: tell those now near the front of that session's queue
 * ("2 patients ahead of you"), in the app and by text. Each appointment is alerted once.
 */
export const onQueueAdvanced = (doctorId: string, sessionStart: Date) =>
    safely("queue advanced", async () => {
        const waiting = await prisma.appointment.findMany({
            where: { doctorId, sessionStart, status: AppointmentStatus.SCHEDULED, tokenNumber: { not: null } },
            orderBy: { tokenNumber: "asc" },
            take: QUEUE_ALERT_AHEAD + 1,
            select: {
                id: true,
                tokenNumber: true,
                patient: { select: { userId: true, contactNumber: true } },
                doctor: { select: { name: true } },
            },
        });

        await NotificationService.notify(
            waiting.map((a, ahead) => {
                const position = ahead === 0 ? "You're next" : `${ahead} patient${ahead === 1 ? "" : "s"} ahead of you`;
                return {
                    userId: a.patient.userId,
                    type: NotificationType.REMINDER,
                    level: NotificationLevel.WARNING,
                    title: `${position} — serial #${a.tokenNumber}`,
                    message: `${dr(a.doctor.name)}'s queue is moving. Please be at the chamber so you don't miss your turn.`,
                    link: LINKS.patientAppointments,
                    dedupeKey: `queue-near:${a.id}`,
                    sms: {
                        to: a.patient.contactNumber,
                        text: `${position} (serial #${a.tokenNumber}) with ${dr(a.doctor.name)}. Please be at the chamber.`,
                    },
                };
            }),
        );
    });

// ================================================================== prescriptions & reviews

export const onPrescriptionIssued = (prescriptionId: string, updated: boolean) =>
    safely("prescription", async () => {
        const rx = await prisma.prescription.findUnique({
            where: { id: prescriptionId },
            select: { followUpDate: true, patient: { select: { userId: true } }, doctor: { select: { name: true } } },
        });
        if (!rx) return;
        await NotificationService.notify({
            userId: rx.patient.userId,
            type: NotificationType.PRESCRIPTION,
            level: NotificationLevel.INFO,
            title: updated ? "Prescription updated" : "New prescription",
            message: `${dr(rx.doctor.name)} ${updated ? "updated" : "wrote"} your prescription. Follow-up: ${when(rx.followUpDate).split(" · ")[0]}.`,
            link: LINKS.patientPrescriptions,
        });
    });

export const onReviewReceived = (reviewId: string) =>
    safely("review", async () => {
        const review = await prisma.review.findUnique({
            where: { id: reviewId },
            select: { rating: true, comment: true, patient: { select: { name: true } }, doctor: { select: { userId: true } } },
        });
        if (!review) return;
        const comment = review.comment?.trim();
        await NotificationService.notify({
            userId: review.doctor.userId,
            type: NotificationType.REVIEW,
            level: review.rating >= 4 ? NotificationLevel.SUCCESS : NotificationLevel.INFO,
            title: `New ${review.rating}★ review`,
            message: `${review.patient.name}${comment ? `: “${comment.length > 120 ? `${comment.slice(0, 117)}…` : comment}”` : " rated your consultation."}`,
            link: LINKS.doctorReviews,
        });
    });

// ================================================================== reminders (cron)

/**
 * Serial reminders, run every few minutes. Each reminder has a dedupe key, so re-runs never
 * send it twice.
 *  - Patients: "today" reminder (visit later today, booked more than 2h ago) and a
 *    "leave now" reminder about an hour before their expected time.
 *  - Doctors: "session starts in an hour" with the number of patients booked.
 */
export const sendDueReminders = async () => {
    const now = Date.now();
    const inOneHour = new Date(now + 60 * 60 * 1000);
    const todayKey = localDateKey(new Date(now));
    const endOfToday = new Date(clinicDateTime(todayKey, "23:59").getTime() + 59_999);
    const twoHoursAgo = new Date(now - 2 * 60 * 60 * 1000);

    const upcoming = await prisma.appointment.findMany({
        where: {
            status: AppointmentStatus.SCHEDULED,
            expectedTime: { gt: new Date(now), lte: endOfToday },
            tokenNumber: { not: null },
        },
        select: {
            id: true,
            tokenNumber: true,
            tokenCode: true,
            expectedTime: true,
            sessionStart: true,
            createdAt: true,
            paymentStatus: true,
            patient: { select: { userId: true, contactNumber: true } },
            doctor: { select: { id: true, userId: true, name: true } },
        },
    });

    const rows: INotificationInput[] = [];
    const sessions = new Map<string, { doctorUserId: string; start: Date; count: number }>();

    for (const a of upcoming) {
        const unpaidNote = a.paymentStatus === PaymentStatus.PAID ? "" : " Payment is still due.";
        const soon = a.expectedTime <= inOneHour;

        if (soon) {
            rows.push({
                userId: a.patient.userId,
                type: NotificationType.REMINDER,
                level: NotificationLevel.WARNING,
                title: `Your turn is near — serial #${a.tokenNumber}`,
                message: `You're expected at ${timeOnly(a.expectedTime)} with ${dr(a.doctor.name)}. Please head to the chamber now.${unpaidNote}`,
                link: LINKS.patientAppointments,
                dedupeKey: `reminder-soon:${a.id}`,
                sms: {
                    to: a.patient.contactNumber,
                    text: `Serial #${a.tokenNumber} with ${dr(a.doctor.name)} is expected at ${timeOnly(a.expectedTime)}. Please head to the chamber now.${unpaidNote}`,
                },
            });
        } else if (a.createdAt <= twoHoursAgo) {
            rows.push({
                userId: a.patient.userId,
                type: NotificationType.REMINDER,
                level: NotificationLevel.INFO,
                title: `Visit today — serial #${a.tokenNumber}`,
                message: `You're expected around ${timeOnly(a.expectedTime)} with ${dr(a.doctor.name)}. Arrive about 10 minutes early.${unpaidNote}`,
                link: LINKS.patientAppointments,
                dedupeKey: `reminder-today:${a.id}`,
                sms: {
                    to: a.patient.contactNumber,
                    text: `Visit today: serial #${a.tokenNumber} with ${dr(a.doctor.name)}, expected around ${timeOnly(a.expectedTime)}. Arrive 10 minutes early.${unpaidNote}`,
                },
            });
        }

        if (a.sessionStart > new Date(now) && a.sessionStart <= inOneHour) {
            const key = `${a.doctor.id}:${a.sessionStart.toISOString()}`;
            const session = sessions.get(key) ?? { doctorUserId: a.doctor.userId, start: a.sessionStart, count: 0 };
            session.count++;
            sessions.set(key, session);
        }
    }

    for (const [key, s] of sessions) {
        rows.push({
            userId: s.doctorUserId,
            type: NotificationType.REMINDER,
            level: NotificationLevel.INFO,
            title: `Session starts at ${timeOnly(s.start)}`,
            message: `${s.count} patient${s.count === 1 ? " is" : "s are"} booked. Open the patient queue to start.`,
            link: LINKS.doctorQueue,
            dedupeKey: `session-soon:${key}`,
        });
    }

    return NotificationService.notify(rows);
};
