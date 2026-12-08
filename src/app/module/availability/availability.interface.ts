import { Weekday } from "../../../generated/prisma/enums";

export interface IUpdateClinicSettingsPayload {
    officeStartTime?: string;
    officeEndTime?: string;
    slotDurationMinutes?: number;
    bookingWindowDays?: number;
}

export interface IAvailabilitySlotInput {
    dayOfWeek: Weekday;
    startTime: string;
    endTime: string;
}
