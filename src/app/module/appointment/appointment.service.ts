import status from "http-status";
// import { uuidv7 } from "zod/mini";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../../generated/prisma/client";
import { PaymentStatus, Role } from "../../../generated/prisma/enums";
import { envVars } from "../../config/env";
import { stripe } from "../../config/stripe.config";
import AppError from "../../errorHelpers/AppError";
import { IRequestUser } from "../../interfaces/requestUser.interface";
import { prisma } from "../../lib/prisma";
import { AppointmentStatus } from './../../../generated/prisma/enums';
import { assignSerial, ISessionWindow, withTokenRetry } from "../../utils/appointmentToken";
import { AvailabilityService } from "../availability/availability.service";
import { PaymentService } from "../payment/payment.service";
import { IBookAppointmentPayload } from "./appointment.interface";
import { sendAppointmentCancelledEmail, sendAppointmentConfirmationEmail } from "./appointment.notifications";
import { onAppointmentBooked, onAppointmentCancelled, onBookingFailed, onQueueAdvanced, onUnpaidAppointmentsReleased, onVisitStatusChanged } from "../notification/notification.events";
import { QueueService } from "../queue/queue.service";

/** Looks up patient, doctor and the requested session, and rejects a second booking in the same session. */
const prepareBooking = async (payload: IBookAppointmentPayload, user: IRequestUser) => {
    const patientData = await prisma.patient.findUniqueOrThrow({
        where: { email: user.email },
    });

    const doctorData = await prisma.doctor.findUniqueOrThrow({
        where: { id: payload.doctorId, isDeleted: false },
    });

    const session = await AvailabilityService.resolveBookableSession(doctorData.id, payload.date, payload.startTime);

    const alreadyBooked = await prisma.appointment.findFirst({
        where: {
            patientId: patientData.id,
            doctorId: doctorData.id,
            sessionStart: session.sessionStart,
            status: { not: AppointmentStatus.CANCELED },
        },
        select: { tokenNumber: true },
    });
    if (alreadyBooked) {
        throw new AppError(status.CONFLICT, `You already have serial #${alreadyBooked.tokenNumber} in this session.`);
    }

    return { patientData, doctorData, session };
}

/** Creates the appointment with the next free serial in the session (inside the booking transaction). */
const createAppointmentWithSerial = async (
    tx: Prisma.TransactionClient,
    doctorId: string,
    patientId: string,
    session: ISessionWindow,
) => {
    const serial = await assignSerial(tx, doctorId, session);
    if (!serial) {
        throw new AppError(status.CONFLICT, "This session is fully booked. Please pick another session.");
    }

    return tx.appointment.create({
        data: {
            doctorId,
            patientId,
            videoCallingId: String(uuidv7()),
            ...serial,
        },
    });
}

/** Stripe needs an integer amount in the smallest currency unit (poisha for BDT). */
const toStripeAmount = (fee: number) => Math.round(fee * 100);

// Pay Now Book Appointment
const bookAppointment = async (payload : IBookAppointmentPayload, user : IRequestUser) => {
    const { patientData, doctorData, session } = await prepareBooking(payload, user);

    const result = await withTokenRetry(() => prisma.$transaction(async (tx) => {
        const appointmentData = await createAppointmentWithSerial(tx, doctorData.id, patientData.id, session);

        const transactionId = String(uuidv7());

        const paymentData = await tx.payment.create({
            data : {
                appointmentId : appointmentData.id,
                amount : doctorData.appointmentFee,
                transactionId
            }
        });
        
        const checkoutSession = await stripe.checkout.sessions.create({
            payment_method_types: ['card'],
            mode: 'payment',
            line_items :[
                {
                    price_data:{
                        currency:"bdt",
                        product_data:{
                            name : `Appointment with Dr. ${doctorData.name}`,
                        },
                        unit_amount : toStripeAmount(doctorData.appointmentFee),
                    },
                    quantity : 1,
                }
            ],
            metadata:{
                appointmentId : appointmentData.id,
                paymentId : paymentData.id,
            },

            success_url: `${envVars.FRONTEND_URL}/dashboard/payment/payment-success?session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${envVars.FRONTEND_URL}/dashboard/my-appointments?error=payment_cancelled`,
        })

        // Tag this as a pay-now checkout so the cleanup job can release the serial if it's abandoned.
        await tx.payment.update({
            where : { id : paymentData.id },
            data : { paymentGatewayData : { flow : "PAY_NOW", checkoutSessionId : checkoutSession.id } },
        });

        return {
            appointmentData,
            paymentData,
            paymentUrl : checkoutSession.url,
        };
    }));
    // The token email for pay-now bookings is sent once Stripe confirms payment.
    await onAppointmentBooked(result.appointmentData.id, "PAY_NOW");

    return {
        appointment : result.appointmentData,
        payment : result.paymentData,
        paymentUrl : result.paymentUrl,
    };
}

const getMyAppointments = async (user: IRequestUser) => {
    //user can be patient or doctor, so we need to check both
    const patientData = await prisma.patient.findUnique({
        where: {
            email: user?.email
        }
    });

    const doctorData = await prisma.doctor.findUnique({
        where: {
            email: user?.email
        }
    });

    let appointments = [];

    if (patientData) {
        appointments = await prisma.appointment.findMany({
            where: {
                patientId: patientData.id
            },
            include: {
                doctor: true,
                payment: { select: { id: true, amount: true, status: true, invoiceUrl: true } },
            },
            orderBy: [{ sessionStart: "desc" }, { tokenNumber: "asc" }],
        });
    } else if (doctorData) {
        appointments = await prisma.appointment.findMany({
            where: {
                doctorId: doctorData.id
            },
            include: {
                patient: true,
                payment: { select: { id: true, amount: true, status: true } },
            },
            // Earliest visit first, then by serial: this list is the doctor's patient queue.
            orderBy: [{ sessionStart: "asc" }, { expectedTime: "asc" }],
        });
    } else {
        throw new Error("User not found");
    }

    return appointments;

}

// 1. Completed Or Cancelled Appointments should not be allowed to update status
// 2. Doctors can only update Appoinment status from schedule to inprogress or inprogress to complted or schedule to cancelled.
// 3. Patients can only cancel the scheduled appointment if it scheduled not completed or cancelled or inprogress. 
// 4. Admin and Super admin can update to any status.

const FINAL_STATUSES: AppointmentStatus[] = [AppointmentStatus.COMPLETED, AppointmentStatus.CANCELED];

/** Status moves a doctor may make on their own appointments. */
const DOCTOR_TRANSITIONS: Partial<Record<AppointmentStatus, AppointmentStatus[]>> = {
    [AppointmentStatus.SCHEDULED]: [AppointmentStatus.INPROGRESS, AppointmentStatus.CANCELED],
    [AppointmentStatus.INPROGRESS]: [AppointmentStatus.COMPLETED],
};

const changeAppointmentStatus = async (appointmentId: string, appointmentStatus: AppointmentStatus, user: IRequestUser) => {
    if (!Object.values(AppointmentStatus).includes(appointmentStatus)) {
        throw new AppError(status.BAD_REQUEST, `Status must be one of: ${Object.values(AppointmentStatus).join(", ")}`);
    }

    const appointmentData = await prisma.appointment.findUniqueOrThrow({
        where: { id: appointmentId },
        include: { doctor: true, patient: true },
    });

    const current = appointmentData.status;

    // Rule 1: completed or cancelled appointments are final (slot/token history stays consistent).
    if (FINAL_STATUSES.includes(current)) {
        throw new AppError(status.BAD_REQUEST, `This appointment is already ${current.toLowerCase()} and can't be changed.`);
    }
    if (current === appointmentStatus) {
        throw new AppError(status.BAD_REQUEST, `The appointment is already ${current.toLowerCase()}.`);
    }

    if (user?.role === Role.DOCTOR) {
        // Rule 2: doctors manage only their own appointments, along the allowed path.
        if (user.email !== appointmentData.doctor.email) {
            throw new AppError(status.FORBIDDEN, "This is not your appointment");
        }
        if (!DOCTOR_TRANSITIONS[current]?.includes(appointmentStatus)) {
            throw new AppError(status.BAD_REQUEST, `Doctors can't move an appointment from ${current} to ${appointmentStatus}.`);
        }
    } else if (user?.role === Role.PATIENT) {
        // Rule 3: patients may only cancel their own appointment while it is still scheduled.
        if (user.email !== appointmentData.patient.email) {
            throw new AppError(status.FORBIDDEN, "This is not your appointment");
        }
        if (current !== AppointmentStatus.SCHEDULED || appointmentStatus !== AppointmentStatus.CANCELED) {
            throw new AppError(status.BAD_REQUEST, "You can only cancel an appointment that hasn't started yet.");
        }
    }
    // Rule 4: admins and super admins may set any status (except reopening final ones, see rule 1).

    const isCancelling = appointmentStatus === AppointmentStatus.CANCELED;

    const updated = await prisma.$transaction(async (tx) => {
        // Cancelling frees the serial so the next booking in that session can take it
        // (the token code keeps the original serial for the record).
        return tx.appointment.update({
            where: { id: appointmentId },
            data: { status: appointmentStatus, ...(isCancelling ? { tokenNumber: null } : {}) },
        });
    });

    // A cancelled appointment must not be payable: expire any checkout link still open (best effort).
    if (isCancelling) {
        const payment = await prisma.payment.findUnique({ where: { appointmentId }, select: { paymentGatewayData: true } });
        const checkoutSessionId = (payment?.paymentGatewayData as { checkoutSessionId?: string } | null)?.checkoutSessionId;
        if (checkoutSessionId) {
            try {
                const checkout = await stripe.checkout.sessions.retrieve(checkoutSessionId);
                if (checkout.status === "open") await stripe.checkout.sessions.expire(checkoutSessionId);
            } catch (error) {
                console.error(`Couldn't expire checkout for cancelled appointment ${appointmentId}:`, (error as Error).message);
            }
        }
    }

    // Tell the patient when someone else cancelled their appointment.
    if (isCancelling && user?.role !== Role.PATIENT) {
        const cancelledBy = user?.role === Role.DOCTOR ? "your doctor" : "the clinic administration";
        await sendAppointmentCancelledEmail(appointmentId, cancelledBy);
    }

    // In-app notifications (bell icon).
    if (isCancelling) {
        await onAppointmentCancelled(
            appointmentId,
            user?.role === Role.PATIENT ? "PATIENT" : user?.role === Role.DOCTOR ? "DOCTOR" : "ADMIN",
        );
    } else {
        await onVisitStatusChanged(appointmentId, appointmentStatus);
    }

    // Live queue: refresh open waiting-room screens now, and alert patients near the front.
    QueueService.notifyQueueChanged(appointmentData.doctorId);
    await onQueueAdvanced(appointmentData.doctorId, appointmentData.sessionStart);

    return updated;
}

// refactoring on include of doctor and patient data in appointment details, we can use query builder to get the data in single query instead of multiple queries in case of doctor and patient both
const getMySingleAppointment = async (appointmentId: string, user: IRequestUser) => {

    const patientData = await prisma.patient.findUnique({
        where: {
            email: user?.email
        }
    });

    const doctorData = await prisma.doctor.findUnique({
        where: {
            email: user?.email
        }
    });

    let appointment;

    if (patientData) {
        appointment = await prisma.appointment.findFirst({
            where: {
                id: appointmentId,
                patientId: patientData.id
            },
            include: {
                doctor: true,
            }
        });
    } else if (doctorData) {
        appointment = await prisma.appointment.findFirst({
            where: {
                id: appointmentId,
                doctorId: doctorData.id
            },
            include: {
                patient: true,
            }
        });
    }

    if (!appointment) {
        throw new AppError(status.NOT_FOUND, "Appointment not found");
    }

    return appointment;
}

// integrate query builder
const getAllAppointments = async () => {
    const appointments = await prisma.appointment.findMany({
        include: {
            doctor: true,
            patient: true,
            payment: { select: { id: true, amount: true, status: true, invoiceUrl: true } },
        },
        orderBy: [{ sessionStart: "desc" }, { expectedTime: "asc" }],
    });
    return appointments;
}

const bookAppointmentWithPayLater = async (payload : IBookAppointmentPayload, user : IRequestUser) => {
    const { patientData, doctorData, session } = await prepareBooking(payload, user);

    const result = await withTokenRetry(() => prisma.$transaction(async (tx) => {
        const appointmentData = await createAppointmentWithSerial(tx, doctorData.id, patientData.id, session);

        const transactionId = String(uuidv7());

        const paymentData = await tx.payment.create({
            data: {
                appointmentId: appointmentData.id,
                amount: doctorData.appointmentFee,
                transactionId,
             }
        });

        return {
            appointment: appointmentData,
            payment: paymentData
        };

    }));

    // Booking is confirmed now (payment due before the visit), so send the token email.
    await sendAppointmentConfirmationEmail(result.appointment.id);
    await onAppointmentBooked(result.appointment.id, "PAY_LATER");

    return result;
}  

const initiatePayment = async (appointmentId: string, user : IRequestUser) => {
    const patientData = await prisma.patient.findUniqueOrThrow({
        where: {
            email: user.email,
        }
    });

    const appointmentData = await prisma.appointment.findUniqueOrThrow({
        where: {
            id: appointmentId,
            patientId: patientData.id,
        },
        include: {
            doctor: true,
            payment : true,
        }
    });

    if(!appointmentData){
        throw new AppError(status.NOT_FOUND, "Appointment not found");
    }

    if(!appointmentData.payment){
        throw new AppError(status.NOT_FOUND, "Payment data not found for this appointment");
    }

    if(appointmentData.payment?.status === PaymentStatus.PAID){
        throw new AppError(status.BAD_REQUEST, "Payment already completed for this appointment");
    };

    if(appointmentData.payment.status === PaymentStatus.REFUNDED){
        throw new AppError(status.BAD_REQUEST, "This payment was refunded. Please contact the clinic to pay again.");
    }

    if(appointmentData.status === AppointmentStatus.CANCELED){
        throw new AppError(status.BAD_REQUEST, "Appointment is canceled");
    }

    const session = await stripe.checkout.sessions.create({
        payment_method_types: ["card"],
        mode: 'payment',
        line_items: [
            {
                price_data: {
                    currency: "bdt",
                    product_data: {
                        name: `Appointment with Dr. ${appointmentData.doctor.name}`,
                    },
                    unit_amount: toStripeAmount(appointmentData.doctor.appointmentFee),
                },
                quantity: 1,
            }
        ],
        metadata: {
            appointmentId: appointmentData.id,
            paymentId: appointmentData.payment.id,
        },

        success_url: `${envVars.FRONTEND_URL}/dashboard/payment/payment-success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${envVars.FRONTEND_URL}/dashboard/my-appointments?error=payment_cancelled`,
    })

    // Remember the checkout so the cleanup job can check/expire it before cancelling.
    // Keep the original flow tag (a pay-now booking stays pay-now).
    const previousFlow = (appointmentData.payment.paymentGatewayData as { flow?: string } | null)?.flow ?? "PAY_LATER";
    await prisma.payment.update({
        where: { id: appointmentData.payment.id },
        data: { paymentGatewayData: { flow: previousFlow, checkoutSessionId: session.id } },
    });

    return {
        paymentUrl: session.url,
    }
}

const cancelUnpaidAppointments = async () => {
    const thirtyMinutesAgo = new Date(Date.now() - 30 * 60 * 1000);

    // Only still-scheduled, unpaid appointments, and only when either:
    //  - a "pay now" checkout was abandoned for 30+ minutes, or
    //  - the appointment time has passed without payment (covers "pay later" bookings).
    // Pay-later bookings are otherwise kept so the patient can pay any time before the visit.
    const unpaidAppointments = await prisma.appointment.findMany({
        where: {
            status: AppointmentStatus.SCHEDULED,
            paymentStatus: PaymentStatus.UNPAID,
            OR: [
                {
                    createdAt: { lte: thirtyMinutesAgo },
                    payment: { paymentGatewayData: { path: ["flow"], equals: "PAY_NOW" } },
                },
                {
                    expectedTime: { lte: new Date() },
                },
            ],
        },
        include: { payment: { select: { paymentGatewayData: true } } },
    });

    if (unpaidAppointments.length === 0) {
        return;
    }

    // Before cancelling, settle any Stripe checkout the patient opened. Checkout links stay payable
    // for 24h, so without this a patient could be charged for an appointment we just cancelled.
    const appointmentToCancel: string[] = [];
    const payNowIds = new Set(
        unpaidAppointments
            .filter((a) => (a.payment?.paymentGatewayData as { flow?: string } | null)?.flow === "PAY_NOW")
            .map((a) => a.id),
    );
    for (const appointment of unpaidAppointments) {
        const checkoutSessionId = (appointment.payment?.paymentGatewayData as { checkoutSessionId?: string } | null)?.checkoutSessionId;
        if (!checkoutSessionId) {
            appointmentToCancel.push(appointment.id);
            continue;
        }
        try {
            const checkout = await stripe.checkout.sessions.retrieve(checkoutSessionId);
            if (checkout.payment_status === "paid") {
                // Paid but not recorded yet (webhook delayed/missing): record it instead of cancelling.
                await PaymentService.fulfillCheckoutSession(checkout, null);
                continue;
            }
            if (checkout.status === "open") {
                await stripe.checkout.sessions.expire(checkoutSessionId);
            }
            appointmentToCancel.push(appointment.id);
        } catch (error) {
            // Stripe unreachable or the checkout just completed: leave it for the next run.
            console.error(`Skipping cancellation of ${appointment.id} this run:`, (error as Error).message);
        }
    }

    if (appointmentToCancel.length === 0) {
        return;
    }

    await prisma.$transaction(async (tx) => {

        await tx.appointment.updateMany({
            where: {
                id: {
                    in: appointmentToCancel,
                },
            },
            data: {
                status: AppointmentStatus.CANCELED,
                tokenNumber: null,
            },
        });

        await tx.payment.deleteMany({
            where: {
                appointmentId: {
                    in: appointmentToCancel,
                },
            },
        });

    });

    await onUnpaidAppointmentsReleased(appointmentToCancel, payNowIds);
}



/** Records a "Booking failed" notification for rejected booking requests (4xx), then rethrows. */
const notifyOnBookingFailure = <A extends [IBookAppointmentPayload, IRequestUser], R>(book: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
        try {
            return await book(...args);
        } catch (error) {
            if (error instanceof AppError && error.statusCode < 500) {
                await onBookingFailed(args[1]?.userId, error.message);
            }
            throw error;
        }
    };

export const AppointmentService = {
    bookAppointment: notifyOnBookingFailure(bookAppointment),
    getMyAppointments,
    changeAppointmentStatus,
    getMySingleAppointment,
    getAllAppointments,
    bookAppointmentWithPayLater: notifyOnBookingFailure(bookAppointmentWithPayLater),
    initiatePayment,
    cancelUnpaidAppointments,
}