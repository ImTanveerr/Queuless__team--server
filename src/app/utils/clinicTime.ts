import { Weekday } from "../../generated/prisma/enums";

/**
 * Clinic-local time. Office hours and doctors' weekly sessions are "HH:mm" in this zone.
 * Bangladesh has no daylight saving, so the UTC offset is fixed.
 */
export const APP_TIME_ZONE = "Asia/Dhaka";
const APP_UTC_OFFSET = "+06:00";

export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** getUTCDay() order: 0 = Sunday. */
const WEEKDAY_BY_INDEX: Weekday[] = [
    Weekday.SUNDAY,
    Weekday.MONDAY,
    Weekday.TUESDAY,
    Weekday.WEDNESDAY,
    Weekday.THURSDAY,
    Weekday.FRIDAY,
    Weekday.SATURDAY,
];

/** "18:30" -> 1110 */
export const toMinutes = (time: string) => {
    const [hours, minutes] = time.split(":").map(Number);
    return hours * 60 + minutes;
};

/** 1110 -> "18:30" */
export const fromMinutes = (total: number) =>
    `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;

/** The clinic-local calendar day of an instant, as "YYYY-MM-DD". */
export const localDateKey = (date: Date) => {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: APP_TIME_ZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).formatToParts(date);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    return `${get("year")}-${get("month")}-${get("day")}`;
};

/** The instant at a clinic-local date ("YYYY-MM-DD") and time ("HH:mm"). */
export const clinicDateTime = (dateKey: string, time: string) =>
    new Date(`${dateKey}T${time}:00.000${APP_UTC_OFFSET}`);

/** "YYYY-MM-DD" + n days. */
export const addDaysToKey = (dateKey: string, days: number) => {
    const date = new Date(`${dateKey}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
};

export const weekdayOfKey = (dateKey: string): Weekday =>
    WEEKDAY_BY_INDEX[new Date(`${dateKey}T00:00:00.000Z`).getUTCDay()];

export const isValidDateKey = (value: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00.000Z`).toISOString().startsWith(value);

/** A clinic-local day as stored in a DATE column (UTC midnight of that day). */
export const dateKeyToDbDate = (dateKey: string) => new Date(`${dateKey}T00:00:00.000Z`);

export const formatLocalDateTime = (date: Date) =>
    new Intl.DateTimeFormat("en-US", {
        timeZone: APP_TIME_ZONE,
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
    }).format(date);

export const formatLocalTime = (date: Date) =>
    new Intl.DateTimeFormat("en-US", { timeZone: APP_TIME_ZONE, hour: "numeric", minute: "2-digit" }).format(date);
