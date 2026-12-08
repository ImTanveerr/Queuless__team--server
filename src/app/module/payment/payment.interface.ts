export interface IAdminPaymentQuery {
    searchTerm?: string;
    page?: string;
    limit?: string;
    sortBy?: string;
    sortOrder?: string;
    status?: string;
    method?: string;
    "appointment.status"?: string;
    /** "true": paid for an appointment that was cancelled, i.e. owed a refund. */
    needsAttention?: string;
}

export interface IRefundPaymentPayload {
    reason?: string;
    /** Also cancel the appointment if it hasn't happened yet. */
    cancelAppointment?: boolean;
}

export interface IRecordCashPaymentPayload {
    note?: string;
}
