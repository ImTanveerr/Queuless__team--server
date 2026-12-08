import { isValid } from "date-fns";

/**
 * Turns a date of birth into a Date. Accepts a plain calendar date ("1994-03-15", read as midnight
 * clinic time) or a full ISO timestamp ("1994-03-14T18:00:00.000Z", what the web form sends).
 */
export const convertToDateTime = (dateString: string | undefined) => {
    if (!dateString) return undefined;

    const date = /^\d{4}-\d{2}-\d{2}$/.test(dateString)
        ? new Date(`${dateString}T00:00:00+06:00`)
        : new Date(dateString);

    return isValid(date) ? date : undefined;
}
