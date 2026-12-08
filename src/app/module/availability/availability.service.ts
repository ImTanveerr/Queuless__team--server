import status from "http-status";
import { AppointmentStatus, UserStatus, Weekday } from "../../../generated/prisma/enums";
import AppError from "../../errorHelpers/AppError";
import { IRequestUser } from "../../interfaces/requestUser.interface";
import { prisma } from "../../lib/prisma";
import { expectedTimeFor, freeSerials, ISessionWindow } from "../../utils/appointmentToken";
import {
    addDaysToKey,
    clinicDateTime,
    fromMinutes,
    isValidDateKey,
    localDateKey,
    toMinutes,
    weekdayOfKey,
} from "../../utils/clinicTime";
import { IAvailabilitySlotInput, IUpdateClinicSettingsPayload } from "./availability.interface";

/** Display order for a week starting on Saturday (the clinic's week). */
export const WEEKDAY_ORDER: Weekday[] = [
    Weekday.SATURDAY,
    Weekday.SUNDAY,
    Weekday.MONDAY,
    Weekday.TUESDAY,
    Weekday.WEDNESDAY,
    Weekday.THURSDAY,
    Weekday.FRIDAY,
];

const sortSlots = <T extends { dayOfWeek: Weekday; startTime: string }>(slots: T[]) =>
    [...slots].sort(
        (a, b) =>
            WEEKDAY_ORDER.indexOf(a.dayOfWeek) - WEEKDAY_ORDER.indexOf(b.dayOfWeek) ||
            a.startTime.localeCompare(b.startTime),
    );

// ---------------------------------------------------------------- clinic settings (admin)

const getSettings = async () =>
    prisma.clinicSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });

const updateSettings = async (payload: IUpdateClinicSettingsPayload) => {
    const current = await getSettings();
    const next = { ...current, ...payload };

    if (toMinutes(next.officeStartTime) >= toMinutes(next.officeEndTime)) {
        throw new AppError(status.BAD_REQUEST, "Office closing time must be after the opening time.");
    }
    if (next.slotDurationMinutes > toMinutes(next.officeEndTime) - toMinutes(next.officeStartTime)) {
        throw new AppError(status.BAD_REQUEST, "The time per patient can't be longer than the office day.");
    }

    const settings = await prisma.clinicSettings.update({
        where: { id: 1 },
        data: {
            officeStartTime: next.officeStartTime,
            officeEndTime: next.officeEndTime,
            slotDurationMinutes: next.slotDurationMinutes,
            bookingWindowDays: next.bookingWindowDays,
        },
    });

    // Doctors' sessions outside the new hours are clipped to office hours when patients book;
    // report them so the admin knows who should adjust.
    const outside = await prisma.doctorAvailability.findMany({
        where: {
            OR: [{ startTime: { lt: settings.officeStartTime } }, { endTime: { gt: settings.officeEndTime } }],
            doctor: { isDeleted: false },
        },
        select: { doctorId: true },
        distinct: ["doctorId"],
    });

    return { settings, doctorsOutsideOfficeHours: outside.length };
};

// ---------------------------------------------------------------- doctor weekly availability

const getDoctorByUser = async (user: IRequestUser) => {
    const doctor = await prisma.doctor.findUnique({ where: { email: user.email } });
    if (!doctor || doctor.isDeleted) {
        throw new AppError(status.NOT_FOUND, "Doctor profile not found");
    }
    return doctor;
};

const getMyAvailability = async (user: IRequestUser) => {
    const doctor = await getDoctorByUser(user);
    const [settings, slots] = await Promise.all([
        getSettings(),
        prisma.doctorAvailability.findMany({ where: { doctorId: doctor.id } }),
    ]);
    return { settings, slots: sortSlots(slots) };
};

/**
 * Replaces the doctor's whole weekly pattern. It repeats every week until the doctor saves again.
 * Appointments already booked keep their serial and expected time.
 */
const replaceMyAvailability = async (user: IRequestUser, slots: IAvailabilitySlotInput[]) => {
    const doctor = await getDoctorByUser(user);
    const settings = await getSettings();
    const officeStart = toMinutes(settings.officeStartTime);
    const officeEnd = toMinutes(settings.officeEndTime);

    const byDay = new Map<Weekday, { start: number; end: number }[]>();

    for (const slot of slots) {
        const start = toMinutes(slot.startTime);
        const end = toMinutes(slot.endTime);
        const label = `${slot.dayOfWeek.toLowerCase()} ${slot.startTime}-${slot.endTime}`;

        if (start >= end) {
            throw new AppError(status.BAD_REQUEST, `End time must be after start time (${label}).`);
        }
        if (start < officeStart || end > officeEnd) {
            throw new AppError(
                status.BAD_REQUEST,
                `Sessions must be within office hours ${settings.officeStartTime}-${settings.officeEndTime} (${label}).`,
            );
        }
        if (end - start < settings.slotDurationMinutes) {
            throw new AppError(
                status.BAD_REQUEST,
                `A session must be at least ${settings.slotDurationMinutes} minutes, the time per patient (${label}).`,
            );
        }

        const sameDay = byDay.get(slot.dayOfWeek) ?? [];
        if (sameDay.some((other) => start < other.end && other.start < end)) {
            throw new AppError(status.BAD_REQUEST, `Sessions on the same day can't overlap (${label}).`);
        }
        sameDay.push({ start, end });
        byDay.set(slot.dayOfWeek, sameDay);
    }

    await prisma.$transaction([
        prisma.doctorAvailability.deleteMany({ where: { doctorId: doctor.id } }),
        prisma.doctorAvailability.createMany({
            data: slots.map((slot) => ({
                doctorId: doctor.id,
                dayOfWeek: slot.dayOfWeek,
                startTime: slot.startTime,
                endTime: slot.endTime,
            })),
        }),
    ]);

    return getMyAvailability(user);
};

/** Admin overview: every active doctor's weekly pattern. */
const getAllDoctorsAvailability = async () => {
    const [settings, doctors] = await Promise.all([
        getSettings(),
        prisma.doctor.findMany({
            where: { isDeleted: false },
            select: {
                id: true,
                name: true,
                email: true,
                profilePhoto: true,
                designation: true,
                availabilities: { select: { id: true, dayOfWeek: true, startTime: true, endTime: true } },
            },
            orderBy: { name: "asc" },
        }),
    ]);

    return {
        settings,
        doctors: doctors.map((doctor) => ({ ...doctor, availabilities: sortSlots(doctor.availabilities) })),
    };
};

// ---------------------------------------------------------------- bookable sessions

interface IClinicSettingsLike {
    officeStartTime: string;
    officeEndTime: string;
    slotDurationMinutes: number;
}

/**
 * Turns one weekly entry into a concrete session on a date, clipped to current office hours.
 * Returns null if nothing bookable is left after clipping.
 */
const buildSession = (
    dateKey: string,
    slot: { startTime: string; endTime: string },
    settings: IClinicSettingsLike,
): ISessionWindow | null => {
    const start = Math.max(toMinutes(slot.startTime), toMinutes(settings.officeStartTime));
    const end = Math.min(toMinutes(slot.endTime), toMinutes(settings.officeEndTime));
    const capacity = Math.floor((end - start) / settings.slotDurationMinutes);
    if (capacity < 1) return null;

    const startTime = fromMinutes(start);
    const endTime = fromMinutes(end);
    return {
        dateKey,
        startTime,
        endTime,
        sessionStart: clinicDateTime(dateKey, startTime),
        sessionEnd: clinicDateTime(dateKey, endTime),
        slotDurationMinutes: settings.slotDurationMinutes,
        capacity,
    };
};

const getActiveDoctor = async (doctorId: string) => {
    const doctor = await prisma.doctor.findFirst({
        where: { id: doctorId, isDeleted: false, user: { status: UserStatus.ACTIVE } },
        select: { id: true, availabilities: { select: { dayOfWeek: true, startTime: true, endTime: true } } },
    });
    if (!doctor) {
        throw new AppError(status.NOT_FOUND, "Doctor not found");
    }
    return doctor;
};

/** Serials held by active (non-cancelled) appointments, keyed by session start. */
const takenSerialsBySession = async (doctorId: string, sessionStarts: Date[]) => {
    const taken = await prisma.appointment.findMany({
        where: {
            doctorId,
            sessionStart: { in: sessionStarts },
            tokenNumber: { not: null },
            status: { not: AppointmentStatus.CANCELED },
        },
        select: { sessionStart: true, tokenNumber: true },
    });
    const map = new Map<number, number[]>();
    for (const row of taken) {
        const key = row.sessionStart.getTime();
        map.set(key, [...(map.get(key) ?? []), row.tokenNumber as number]);
    }
    return map;
};

/**
 * Upcoming sessions a patient can book, from today through the booking window, with how many
 * serials are left and the serial/expected time the next patient would get.
 */
const getDoctorSessions = async (doctorId: string) => {
    const [settings, doctor] = await Promise.all([getSettings(), getActiveDoctor(doctorId)]);
    const now = new Date();
    const today = localDateKey(now);

    const sessions: ISessionWindow[] = [];
    for (let day = 0; day < settings.bookingWindowDays; day++) {
        const dateKey = addDaysToKey(today, day);
        const weekday = weekdayOfKey(dateKey);
        for (const slot of sortSlots(doctor.availabilities.filter((s) => s.dayOfWeek === weekday))) {
            const session = buildSession(dateKey, slot, settings);
            if (session && session.sessionEnd > now) sessions.push(session);
        }
    }

    const taken = await takenSerialsBySession(doctor.id, sessions.map((s) => s.sessionStart));

    return {
        settings,
        sessions: sessions.map((session) => {
            const takenSerials = taken.get(session.sessionStart.getTime()) ?? [];
            const free = freeSerials(session, takenSerials, now);
            return {
                date: session.dateKey,
                dayOfWeek: weekdayOfKey(session.dateKey),
                startTime: session.startTime,
                endTime: session.endTime,
                sessionStart: session.sessionStart,
                sessionEnd: session.sessionEnd,
                slotDurationMinutes: session.slotDurationMinutes,
                capacity: session.capacity,
                booked: takenSerials.length,
                available: free.length,
                nextSerial: free[0] ?? null,
                nextExpectedTime: free[0] ? expectedTimeFor(session, free[0]) : null,
            };
        }),
    };
};

/**
 * Validates that the doctor currently offers a session on this date at this start time
 * (as listed by getDoctorSessions) and returns it.
 */
const resolveBookableSession = async (doctorId: string, date: string, startTime: string) => {
    if (!isValidDateKey(date)) {
        throw new AppError(status.BAD_REQUEST, "Invalid date. Use YYYY-MM-DD.");
    }

    const [settings, doctor] = await Promise.all([getSettings(), getActiveDoctor(doctorId)]);
    const today = localDateKey(new Date());
    const lastDay = addDaysToKey(today, settings.bookingWindowDays - 1);

    if (date < today || date > lastDay) {
        throw new AppError(status.BAD_REQUEST, `You can book from today up to ${settings.bookingWindowDays} days ahead.`);
    }

    const weekday = weekdayOfKey(date);
    const session = doctor.availabilities
        .filter((slot) => slot.dayOfWeek === weekday)
        .map((slot) => buildSession(date, slot, settings))
        .find((candidate) => candidate?.startTime === startTime);

    if (!session) {
        throw new AppError(status.BAD_REQUEST, "The doctor doesn't have a session at that time. Please pick another session.");
    }
    if (session.sessionEnd <= new Date()) {
        throw new AppError(status.BAD_REQUEST, "This session has already ended. Please pick a later session.");
    }

    return session;
};

export const AvailabilityService = {
    getSettings,
    updateSettings,
    getMyAvailability,
    replaceMyAvailability,
    getAllDoctorsAvailability,
    getDoctorSessions,
    resolveBookableSession,
};
