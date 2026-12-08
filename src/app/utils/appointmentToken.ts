import { Prisma } from "../../generated/prisma/client";
import { dateKeyToDbDate, localDateKey } from "./clinicTime";

export { formatLocalDateTime, formatLocalTime } from "./clinicTime";

/** One concrete occurrence of a doctor's weekly session, e.g. Saturday 12 Dec, 18:00-20:00. */
export interface ISessionWindow {
    dateKey: string;
    startTime: string;
    endTime: string;
    sessionStart: Date;
    sessionEnd: Date;
    slotDurationMinutes: number;
    /** How many patients fit: whole slots between start and end. */
    capacity: number;
}

export const expectedTimeFor = (session: ISessionWindow, serial: number) =>
    new Date(session.sessionStart.getTime() + (serial - 1) * session.slotDurationMinutes * 60_000);

/**
 * Serials still bookable in a session: not held by an active appointment and not already in the past.
 * `takenSerials` are the serials of the session's non-cancelled appointments.
 */
export const freeSerials = (session: ISessionWindow, takenSerials: Iterable<number>, now = new Date()) => {
    const taken = new Set(takenSerials);
    const free: number[] = [];
    for (let serial = 1; serial <= session.capacity; serial++) {
        if (!taken.has(serial) && expectedTimeFor(session, serial) > now) free.push(serial);
    }
    return free;
};

/**
 * Gives the patient the lowest free serial in the session: the 1st patient is serial 1 and is
 * expected at the session start, the 2nd is serial 2 one slot later, and so on. A cancelled
 * appointment frees its serial, so the next booking fills that gap.
 * Concurrent bookings are protected by the (doctorId, sessionStart, tokenNumber) unique index;
 * callers retry with `withTokenRetry` if two bookings race for the same serial.
 * Returns null when the session is full.
 */
export const assignSerial = async (tx: Prisma.TransactionClient, doctorId: string, session: ISessionWindow) => {
    const taken = await tx.appointment.findMany({
        where: { doctorId, sessionStart: session.sessionStart, tokenNumber: { not: null } },
        select: { tokenNumber: true },
    });

    const [serial] = freeSerials(session, taken.map((a) => a.tokenNumber as number));
    if (!serial) return null;

    const dateKey = localDateKey(session.sessionStart);
    const yymmdd = dateKey.slice(2).replace(/-/g, "");
    const hhmm = session.startTime.replace(":", "");
    const doctorCode = doctorId.replace(/-/g, "").slice(-4).toUpperCase();

    return {
        tokenNumber: serial,
        tokenDate: dateKeyToDbDate(dateKey),
        tokenCode: `QL-${yymmdd}-${hhmm}-${doctorCode}-${String(serial).padStart(2, "0")}`,
        sessionStart: session.sessionStart,
        sessionEnd: session.sessionEnd,
        expectedTime: expectedTimeFor(session, serial),
    };
};

const isTokenConflict = (error: unknown) =>
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002" &&
    /token/i.test(JSON.stringify(error.meta ?? {}) + error.message);

/** Re-runs a booking transaction if a concurrent booking took the same serial. */
export const withTokenRetry = async <T,>(run: () => Promise<T>, attempts = 3): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
        try {
            return await run();
        } catch (error) {
            if (attempt >= attempts || !isTokenConflict(error)) throw error;
        }
    }
};
