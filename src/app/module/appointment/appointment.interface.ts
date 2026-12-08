export interface IBookAppointmentPayload {
    doctorId : string,
    /** Session date, clinic-local "YYYY-MM-DD". */
    date : string,
    /** Session start, "HH:mm", as listed by GET /availability/doctors/:doctorId/sessions. */
    startTime : string,
}
