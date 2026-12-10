import status from "http-status";
import { PaymentStatus } from "../../../generated/prisma/enums";
import AppError from "../../errorHelpers/AppError";
import { prisma } from "../../lib/prisma";
import {
    amountInWords,
    clinicInfo,
    CONTENT_WIDTH,
    documentNumber,
    ensureSpace,
    fmtDate,
    fmtDateTime,
    fmtMoney,
    fmtTime,
    label,
    PAGE,
    PDF_COLORS as C,
    PdfDoc,
    renderPdf,
    stamp,
} from "../../utils/pdfDocument";

/** Bumped when the invoice layout changes; stored PDFs from an older design are rebuilt when opened. */
export const INVOICE_DESIGN = "v2";

export type InvoiceStatus = "PAID" | "UNPAID" | "REFUNDED";

/** One billed line. */
export interface InvoiceItem {
    title: string;
    /** Smaller grey lines under the title. */
    details?: string;
    amount: number;
}

export interface InvoicePdfData {
    invoiceNumber: string;
    issueDate: Date;
    status: InvoiceStatus;
    patient: { id: string; name: string; email: string; phone?: string | null; address?: string | null };
    doctor: { name: string; designation?: string | null; qualification?: string | null; specialties: string[]; workplace?: string | null };
    /** The visit, for consultation invoices. */
    appointment?: { expectedTime: Date; sessionStart: Date; sessionEnd: Date; tokenNumber?: number | null; tokenCode?: string | null };
    /** Line items; defaults to the consultation fee for `appointment`. */
    items?: InvoiceItem[];
    /** Title above the doctor on the right ("Consultation" by default). */
    doctorHeading?: string;
    /** Replaces the default notes. */
    notes?: string[];
    amount: number;
    transactionId: string;
    method?: "CARD" | "CASH" | null;
    paidAt?: Date | null;
    /** Stripe payment reference, when paid by card. */
    reference?: string | null;
    refundedAt?: Date | null;
    refundReason?: string | null;
}

const M = PAGE.margin;
const RIGHT = PAGE.width - M;

const STATUS_STYLE: Record<InvoiceStatus, { color: string; text: string }> = {
    PAID: { color: C.paid, text: "PAID" },
    UNPAID: { color: C.unpaid, text: "UNPAID" },
    REFUNDED: { color: C.refunded, text: "REFUNDED" },
};

const drawHeader = (doc: PdfDoc, data: InvoicePdfData) => {
    // Left: clinic letterhead
    doc.font("Helvetica-Bold").fontSize(22).fillColor(C.brand).text(clinicInfo.name, M, M);
    doc.font("Helvetica").fontSize(9).fillColor(C.muted).text(clinicInfo.tagline);
    doc.moveDown(0.4).fontSize(8.5).fillColor(C.ink);
    [clinicInfo.address, clinicInfo.phone && `Phone: ${clinicInfo.phone}`, `Email: ${clinicInfo.email}`, clinicInfo.website]
        .filter(Boolean)
        .forEach((line) => doc.text(line as string, { width: 250 }));
    const leftBottom = doc.y;

    // Right: title + invoice facts
    doc.font("Helvetica-Bold").fontSize(26).fillColor(C.ink).text("INVOICE", M, M - 2, { width: CONTENT_WIDTH, align: "right", characterSpacing: 1.5 });

    const facts: [string, string][] = [
        ["Invoice No.", data.invoiceNumber],
        ["Issue date", fmtDate(data.issueDate)],
    ];
    if (data.status === "UNPAID" && data.appointment) facts.push(["Due by", fmtDateTime(data.appointment.expectedTime)]);
    if (data.paidAt && data.status !== "UNPAID") facts.push(["Paid on", fmtDate(data.paidAt)]);
    if (data.status === "REFUNDED" && data.refundedAt) facts.push(["Refunded on", fmtDate(data.refundedAt)]);
    if (data.appointment?.tokenCode) facts.push(["Token", data.appointment.tokenCode]);

    let y = M + 34;
    const labelX = RIGHT - 230;
    facts.forEach(([key, value]) => {
        doc.font("Helvetica").fontSize(8.5).fillColor(C.muted).text(key, labelX, y, { width: 80 });
        doc.font("Helvetica-Bold").fontSize(8.5).fillColor(C.ink).text(value, labelX + 80, y, { width: 150, align: "right" });
        y += 13;
    });

    const bottom = Math.max(leftBottom, y) + 10;
    doc.rect(M, bottom, CONTENT_WIDTH, 2.5).fill(C.brand);
    doc.y = bottom + 16;
};

const drawParties = (doc: PdfDoc, data: InvoicePdfData) => {
    const top = doc.y;
    const colWidth = (CONTENT_WIDTH - 24) / 2;
    const rightX = M + colWidth + 24;

    label(doc, "Billed to", M, top);
    doc.font("Helvetica-Bold").fontSize(11).fillColor(C.ink).text(data.patient.name, M, top + 13, { width: colWidth });
    doc.font("Helvetica").fontSize(9).fillColor(C.ink);
    [data.patient.email, data.patient.phone, data.patient.address, `Patient ID: ${data.patient.id.slice(-8).toUpperCase()}`]
        .filter(Boolean)
        .forEach((line) => doc.text(line as string, M, doc.y + 1, { width: colWidth }));
    const leftBottom = doc.y;

    label(doc, data.doctorHeading ?? "Consultation", rightX, top);
    doc.font("Helvetica-Bold").fontSize(11).fillColor(C.ink).text(data.doctor.name, rightX, top + 13, { width: colWidth });
    doc.font("Helvetica").fontSize(9).fillColor(C.ink);
    [
        [data.doctor.qualification, data.doctor.designation].filter(Boolean).join(", "),
        data.doctor.specialties.join(", "),
        data.doctor.workplace,
    ]
        .filter(Boolean)
        .forEach((line) => doc.text(line as string, rightX, doc.y + 1, { width: colWidth }));
    const rightBottom = doc.y;

    doc.y = Math.max(leftBottom, rightBottom) + 18;
};

const COLS = {
    no: { x: M + 10, w: 18 },
    desc: { x: M + 34, w: 262 },
    qty: { x: M + 300, w: 36 },
    unit: { x: M + 340, w: 80 },
    amount: { x: M + 424, w: CONTENT_WIDTH - 434 },
};

/** The consultation line for an appointment invoice. */
const consultationItem = (data: InvoicePdfData): InvoiceItem[] => {
    const { appointment } = data;
    if (!appointment) return [];
    return [{
        title: "Doctor consultation fee",
        details: [
            `${data.doctor.name}${data.doctor.specialties.length ? ` (${data.doctor.specialties.join(", ")})` : ""}`,
            `Visit: ${fmtDateTime(appointment.expectedTime)}${appointment.tokenNumber ? ` · Serial #${appointment.tokenNumber}` : ""}`,
            `Session: ${fmtTime(appointment.sessionStart)} – ${fmtTime(appointment.sessionEnd)}`,
        ].join("\n"),
        amount: data.amount,
    }];
};

const drawItemsHeader = (doc: PdfDoc) => {
    const headerY = doc.y;
    doc.rect(M, headerY, CONTENT_WIDTH, 22).fill(C.brand);
    doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#ffffff");
    const headY = headerY + 7;
    doc.text("#", COLS.no.x, headY, { width: COLS.no.w });
    doc.text("DESCRIPTION", COLS.desc.x, headY, { width: COLS.desc.w });
    doc.text("QTY", COLS.qty.x, headY, { width: COLS.qty.w, align: "center" });
    doc.text("UNIT PRICE", COLS.unit.x, headY, { width: COLS.unit.w, align: "right" });
    doc.text("AMOUNT", COLS.amount.x, headY, { width: COLS.amount.w, align: "right" });
    doc.y = headerY + 22;
};

const drawItems = (doc: PdfDoc, data: InvoicePdfData) => {
    const items = data.items ?? consultationItem(data);
    drawItemsHeader(doc);

    items.forEach((item, index) => {
        doc.font("Helvetica").fontSize(8.5);
        const detailsHeight = item.details ? doc.heightOfString(item.details, { width: COLS.desc.w, lineGap: 1.5 }) + 2 : 0;
        doc.font("Helvetica-Bold").fontSize(9.5);
        const titleHeight = doc.heightOfString(item.title, { width: COLS.desc.w });
        const rowHeight = 18 + titleHeight + detailsHeight;

        // Long lists continue on the next page with the column header repeated.
        if (doc.y + rowHeight > PAGE.height - PAGE.margin - 60) {
            doc.addPage();
            doc.y = PAGE.margin;
            drawItemsHeader(doc);
        }

        const rowY = doc.y;
        if (index % 2 === 0) doc.rect(M, rowY, CONTENT_WIDTH, rowHeight).fill(C.zebra);

        const textY = rowY + 9;
        doc.font("Helvetica").fontSize(9.5).fillColor(C.ink).text(String(index + 1), COLS.no.x, textY, { width: COLS.no.w });
        doc.font("Helvetica-Bold").fontSize(9.5).fillColor(C.ink).text(item.title, COLS.desc.x, textY, { width: COLS.desc.w });
        if (item.details) {
            doc.font("Helvetica").fontSize(8.5).fillColor(C.muted).text(item.details, COLS.desc.x, doc.y + 2, { width: COLS.desc.w, lineGap: 1.5 });
        }
        doc.font("Helvetica").fontSize(9.5).fillColor(C.ink);
        doc.text("1", COLS.qty.x, textY, { width: COLS.qty.w, align: "center" });
        doc.text(fmtMoney(item.amount), COLS.unit.x, textY, { width: COLS.unit.w, align: "right" });
        doc.font("Helvetica-Bold").text(fmtMoney(item.amount), COLS.amount.x, textY, { width: COLS.amount.w, align: "right" });

        doc.y = rowY + rowHeight;
    });

    doc.moveTo(M, doc.y).lineTo(RIGHT, doc.y).lineWidth(0.8).strokeColor(C.line).stroke();
    doc.y += 16;
};

const drawTotalsAndPayment = (doc: PdfDoc, data: InvoicePdfData) => {
    ensureSpace(doc, 190);
    const top = doc.y;

    // Right: totals
    const boxX = RIGHT - 220;
    const rows: { label: string; value: string; strong?: boolean; band?: boolean }[] = [
        { label: "Subtotal", value: fmtMoney(data.amount) },
        { label: "Discount", value: fmtMoney(0) },
        { label: "Total", value: fmtMoney(data.amount), strong: true, band: true },
    ];
    if (data.status === "UNPAID") {
        rows.push({ label: "Amount paid", value: fmtMoney(0) }, { label: "Balance due", value: fmtMoney(data.amount), strong: true });
    } else if (data.status === "PAID") {
        rows.push({ label: "Amount paid", value: fmtMoney(data.amount) }, { label: "Balance due", value: fmtMoney(0), strong: true });
    } else {
        rows.push(
            { label: "Amount paid", value: fmtMoney(data.amount) },
            { label: "Refunded", value: `- ${fmtMoney(data.amount)}` },
            { label: "Net amount", value: fmtMoney(0), strong: true },
        );
    }

    let y = top;
    rows.forEach((row) => {
        const height = row.band ? 24 : 18;
        if (row.band) doc.rect(boxX, y, 220, height).fill(C.brandLight);
        const textY = y + (row.band ? 7 : 4);
        doc.font(row.strong ? "Helvetica-Bold" : "Helvetica").fontSize(row.strong ? 10 : 9)
            .fillColor(row.band ? C.brandDark : C.ink)
            .text(row.label, boxX + 10, textY, { width: 100 })
            .text(row.value, boxX + 100, textY, { width: 110, align: "right" });
        y += height;
    });
    doc.moveTo(boxX, y + 2).lineTo(RIGHT, y + 2).lineWidth(0.8).strokeColor(C.line).stroke();
    const totalsBottom = y + 2;

    // Left: amount in words + payment details
    const leftWidth = boxX - M - 24;
    label(doc, "Amount in words", M, top);
    doc.font("Helvetica-Oblique").fontSize(9.5).fillColor(C.ink).text(amountInWords(data.amount), M, top + 12, { width: leftWidth });

    label(doc, "Payment details", M, doc.y + 12);
    const method = data.method === "CASH" ? "Cash at clinic counter" : data.method === "CARD" ? "Card (online, via Stripe)" : "Not paid yet";
    const details: [string, string][] = [
        ["Method", method],
        ["Transaction ID", data.transactionId],
    ];
    if (data.reference) details.push(["Reference", data.reference]);
    if (data.paidAt && data.status !== "UNPAID") details.push(["Paid on", fmtDateTime(data.paidAt)]);
    let detailY = doc.y + 4;
    details.forEach(([key, value]) => {
        doc.font("Helvetica").fontSize(8.5).fillColor(C.muted).text(key, M, detailY, { width: 80 });
        doc.font("Helvetica").fontSize(8.5).fillColor(C.ink).text(value, M + 80, detailY, { width: leftWidth - 80 });
        detailY = doc.y + 3;
    });

    const style = STATUS_STYLE[data.status];
    stamp(doc, style.text, style.color, RIGHT - 110, totalsBottom + 42);

    doc.y = Math.max(detailY, totalsBottom + 72) + 14;
};

const drawNotes = (doc: PdfDoc, data: InvoicePdfData) => {
    const notes: string[] = data.notes ??
        (data.status === "UNPAID" && data.appointment
            ? [
                `Please pay before your appointment on ${fmtDateTime(data.appointment.expectedTime)}, online from your ${clinicInfo.name} dashboard or at the clinic counter.`,
                "Appointments still unpaid when the appointment time passes are cancelled automatically.",
                "Bring your serial token and arrive about 10 minutes before your expected time.",
            ]
            : data.status === "PAID"
                ? [
                    "This invoice confirms payment in full for the service listed above. Keep it for your records.",
                    "Bring your serial token and arrive about 10 minutes before your expected time.",
                ]
                : [
                    `The full amount was refunded${data.refundedAt ? ` on ${fmtDate(data.refundedAt)}` : ""}${data.refundReason ? `. Reason: ${data.refundReason}` : ""}.`,
                    data.method === "CASH"
                        ? "The refund was paid back in cash at the clinic."
                        : "Card refunds usually appear on your statement within 5–10 business days.",
                ]);

    ensureSpace(doc, 90);
    const top = doc.y;
    doc.rect(M, top, 3, 14 + notes.length * 14).fill(C.brand);
    label(doc, "Notes", M + 12, top);
    doc.font("Helvetica").fontSize(8.5).fillColor(C.ink);
    let y = top + 13;
    notes.forEach((note) => {
        doc.text(`•  ${note}`, M + 12, y, { width: CONTENT_WIDTH - 12 });
        y = doc.y + 2;
    });
    doc.y = y + 14;

    ensureSpace(doc, 40);
    doc.font("Helvetica-Bold").fontSize(10).fillColor(C.brand)
        .text(`Thank you for choosing ${clinicInfo.name}.`, M, doc.y, { width: CONTENT_WIDTH, align: "center" });
    doc.font("Helvetica").fontSize(8.5).fillColor(C.muted)
        .text(`Questions about this invoice? Write to ${clinicInfo.email} and quote ${data.invoiceNumber}.`, { width: CONTENT_WIDTH, align: "center" });
};

/** Renders an invoice like a clinic would print it: letterhead, parties, line items, totals and a status stamp. */
export const generateInvoicePdf = (data: InvoicePdfData): Promise<Buffer> =>
    renderPdf(
        {
            title: `Invoice ${data.invoiceNumber}`,
            subject: data.appointment ? `Consultation with ${data.doctor.name}` : `Services prescribed by ${data.doctor.name}`,
            footer: `${clinicInfo.name} · Invoice ${data.invoiceNumber} · Computer-generated invoice; no signature required.`,
        },
        (doc) => {
            drawHeader(doc, data);
            drawParties(doc, data);
            drawItems(doc, data);
            drawTotalsAndPayment(doc, data);
            drawNotes(doc, data);
        },
    );

interface InvoiceOverrides {
    /** Use when the payment is being recorded in the same step (the database still says UNPAID). */
    status?: InvoiceStatus;
    paidAt?: Date;
    method?: "CARD" | "CASH";
    reference?: string | null;
}

/** Loads an appointment's payment, patient and doctor and renders its invoice. */
export const buildInvoicePdf = async (appointmentId: string, overrides: InvoiceOverrides = {}) => {
    const appointment = await prisma.appointment.findUnique({
        where: { id: appointmentId },
        include: {
            patient: true,
            doctor: { include: { specialties: { include: { specialty: { select: { title: true } } } } } },
            payment: true,
        },
    });
    if (!appointment?.payment) throw new AppError(status.NOT_FOUND, "No payment found for this appointment");

    const { payment, patient, doctor } = appointment;
    const gateway = payment.paymentGatewayData as { payment_intent?: unknown } | null;
    const invoiceStatus = overrides.status ?? (payment.status as InvoiceStatus);
    const paidAt = overrides.paidAt ?? payment.paidAt ?? (payment.status === PaymentStatus.UNPAID ? null : payment.updatedAt);

    return generateInvoicePdf({
        invoiceNumber: documentNumber("INV", payment.createdAt, payment.id),
        issueDate: invoiceStatus === "UNPAID" ? payment.createdAt : paidAt ?? payment.createdAt,
        status: invoiceStatus,
        patient: { id: patient.id, name: patient.name, email: patient.email, phone: patient.contactNumber, address: patient.address },
        doctor: {
            name: doctor.name,
            designation: doctor.designation,
            qualification: doctor.qualification,
            specialties: doctor.specialties.map((s) => s.specialty.title),
            workplace: doctor.currentWorkingPlace,
        },
        appointment: {
            expectedTime: appointment.expectedTime,
            sessionStart: appointment.sessionStart,
            sessionEnd: appointment.sessionEnd,
            tokenNumber: appointment.tokenNumber ?? (Number(appointment.tokenCode?.split("-").pop()) || null),
            tokenCode: appointment.tokenCode,
        },
        amount: payment.amount,
        transactionId: payment.transactionId,
        method: overrides.method ?? payment.method ?? (invoiceStatus === "UNPAID" ? null : "CARD"),
        paidAt: invoiceStatus === "UNPAID" ? null : paidAt,
        reference: overrides.reference !== undefined ? overrides.reference : typeof gateway?.payment_intent === "string" ? gateway.payment_intent : null,
        refundedAt: payment.refundedAt,
        refundReason: payment.refundReason,
    });
};
