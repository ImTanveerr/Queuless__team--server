import { Prisma } from "../../../generated/prisma/client";
import { prisma } from "../../lib/prisma";
import {
    ageFrom,
    clinicInfo,
    CONTENT_WIDTH,
    documentNumber,
    fmtDate,
    fmtDateTime,
    fmtTime,
    fmtWeekday,
    PAGE,
    PDF_COLORS as C,
    PdfDoc,
    renderPdf,
    titleCase,
} from "../../utils/pdfDocument";

/** Bumped when the layout changes; stored PDFs from an older design are rebuilt when opened. */
export const PRESCRIPTION_DESIGN = "v4";

export interface PrescriptionMedicineLine {
    name: string;
    dosage?: string | null;
    morning: boolean;
    noon: boolean;
    night: boolean;
    mealTiming: "BEFORE_MEAL" | "AFTER_MEAL";
    duration?: string | null;
    notes?: string | null;
}

export interface PrescriptionTestLine {
    name: string;
    notes?: string | null;
}

export interface PrescriptionPdfData {
    prescriptionNumber: string;
    issuedAt: Date;
    /** Set when the doctor revised the prescription after issuing it. */
    revisedAt?: Date | null;
    doctor: {
        name: string;
        qualification?: string | null;
        designation?: string | null;
        specialties: string[];
        registrationNumber?: string | null;
        workplace?: string | null;
    };
    patient: {
        id: string;
        name: string;
        phone?: string | null;
        gender?: string | null;
        dateOfBirth?: Date | null;
        bloodGroup?: string | null;
        height?: string | null;
        weight?: string | null;
        hasAllergies?: boolean;
        hasDiabetes?: boolean;
        smokingStatus?: boolean;
        pregnancyStatus?: boolean;
    };
    visit: { expectedTime: Date; tokenCode?: string | null };
    medicines: PrescriptionMedicineLine[];
    tests: PrescriptionTestLine[];
    advice?: string | null;
    followUpDate?: Date | null;
}

const M = PAGE.margin;
const RIGHT = PAGE.width - M;
const BOTTOM_LIMIT = PAGE.height - M - 40;

const SOFT = {
    card: "#f8fafc",
    border: "#e2e8f0",
    amberBg: "#fef3c7",
    amberText: "#92400e",
    redBg: "#fee2e2",
    redText: "#991b1b",
    violetBg: "#ede9fe",
    violetText: "#5b21b6",
    greenBg: "#dcfce7",
    greenText: "#166534",
};

const BLOOD_GROUP: Record<string, string> = {
    A_POSITIVE: "A+", A_NEGATIVE: "A-", B_POSITIVE: "B+", B_NEGATIVE: "B-",
    AB_POSITIVE: "AB+", AB_NEGATIVE: "AB-", O_POSITIVE: "O+", O_NEGATIVE: "O-",
};

const withTitle = (name: string) => (/^dr\.?\s/i.test(name.trim()) ? name.trim() : `Dr. ${name.trim()}`);
const doseCode = (m: PrescriptionMedicineLine) => [m.morning, m.noon, m.night].map((on) => (on ? "1" : "0")).join(" + ");

/** Plain-text version for emails and notifications. */
export const prescriptionSummaryText = (data: { medicines: PrescriptionMedicineLine[]; tests: PrescriptionTestLine[]; advice?: string | null }) => {
    const parts: string[] = [];
    if (data.medicines.length) {
        parts.push("Medicines:\n" + data.medicines.map((m, i) =>
            `${i + 1}. ${m.name} (${doseCode(m)})\n   ${medicineSentence(m)}${m.notes ? ` ${m.notes}` : ""}`).join("\n"));
    }
    if (data.tests.length) {
        parts.push("Tests:\n" + data.tests.map((t) => `• ${t.name}${t.notes ? ` (${t.notes})` : ""}`).join("\n"));
    }
    if (data.advice) parts.push(`Advice:\n${data.advice}`);
    return parts.join("\n\n");
};

// ---- small drawing pieces ----

interface PillStyle { bg?: string; fg: string; border?: string; width?: number; size?: number }

const pill = (doc: PdfDoc, text: string, x: number, y: number, style: PillStyle) => {
    const size = style.size ?? 7.5;
    doc.font("Helvetica-Bold").fontSize(size);
    const width = style.width ?? doc.widthOfString(text) + 14;
    const height = size + 9;
    if (style.bg) doc.roundedRect(x, y, width, height, height / 2).fill(style.bg);
    if (style.border) doc.roundedRect(x, y, width, height, height / 2).lineWidth(0.7).strokeColor(style.border).stroke();
    doc.font("Helvetica-Bold").fontSize(size).fillColor(style.fg).text(text, x, y + 4.6, { width, align: "center", lineBreak: false });
    return width;
};

const caption = (doc: PdfDoc, text: string, x: number, y: number, color: string = C.muted) =>
    doc.font("Helvetica-Bold").fontSize(7).fillColor(color).text(text.toUpperCase(), x, y, { characterSpacing: 0.8, lineBreak: false });

const sectionTitle = (doc: PdfDoc, title: string, count?: number) => {
    const y = doc.y;
    doc.roundedRect(M, y + 1, 4, 14, 2).fill(C.brand);
    doc.font("Helvetica-Bold").fontSize(12).fillColor(C.ink).text(title, M + 12, y, { lineBreak: false });
    if (count !== undefined) {
        doc.font("Helvetica-Bold").fontSize(12);
        const x = M + 12 + doc.widthOfString(title) + 8;
        pill(doc, String(count), x, y - 1.5, { bg: C.brandLight, fg: C.brandDark, size: 7.5 });
    }
    doc.y = y + 22;
};

const newPage = (doc: PdfDoc) => {
    doc.addPage();
    doc.y = M;
};

// ---- sections ----
// Print-first: white page, colour only as accents, every cue also readable in black and white.

const drawHeader = (doc: PdfDoc, data: PrescriptionPdfData) => {
    doc.rect(0, 0, PAGE.width, 5).fill(C.brand);

    const top = M - 6;
    const leftWidth = 320;
    doc.font("Helvetica-Bold").fontSize(18).fillColor(C.brandDark)
        .text(withTitle(data.doctor.name), M, top, { width: leftWidth, lineBreak: false, ellipsis: true });
    let y = top + 23;
    const subtitle = [data.doctor.qualification, data.doctor.designation].filter(Boolean).join("  ·  ");
    if (subtitle) {
        doc.font("Helvetica").fontSize(9).fillColor(C.ink).text(subtitle, M, y, { width: leftWidth, lineBreak: false, ellipsis: true });
        y += 13;
    }
    const meta = [data.doctor.workplace, data.doctor.registrationNumber && `Reg. No. ${data.doctor.registrationNumber}`].filter(Boolean).join("  ·  ");
    if (meta) {
        doc.font("Helvetica").fontSize(8).fillColor(C.muted).text(meta, M, y, { width: leftWidth, lineBreak: false, ellipsis: true });
        y += 14;
    }
    let chipX = M;
    data.doctor.specialties.slice(0, 4).forEach((specialty) => {
        doc.font("Helvetica-Bold").fontSize(7);
        if (chipX + doc.widthOfString(specialty) + 14 > M + leftWidth) return;
        chipX += pill(doc, specialty, chipX, y, { bg: C.brandLight, fg: C.brandDark, size: 7 }) + 4;
    });
    if (data.doctor.specialties.length) y += 20;

    // Right: clinic, document number, date
    const rightWidth = 175;
    const rightX = RIGHT - rightWidth;
    doc.font("Helvetica-Bold").fontSize(12).fillColor(C.brand).text(clinicInfo.name, rightX, top + 2, { width: rightWidth, align: "right" });
    doc.font("Helvetica").fontSize(7.5).fillColor(C.muted);
    [clinicInfo.address, clinicInfo.phone, clinicInfo.email, clinicInfo.website]
        .filter(Boolean)
        .forEach((line) => doc.text(line as string, rightX, doc.y + 1, { width: rightWidth, align: "right", lineBreak: false }));
    const rightY = Math.max(doc.y + 6, top + 44);
    doc.font("Helvetica-Bold").fontSize(8.5).fillColor(C.ink).text(data.prescriptionNumber, rightX, rightY, { width: rightWidth, align: "right" });
    doc.font("Helvetica").fontSize(8).fillColor(C.muted).text(fmtDateTime(data.issuedAt), rightX, doc.y + 1, { width: rightWidth, align: "right" });

    const ruleY = Math.max(y, doc.y) + 8;
    doc.moveTo(M, ruleY).lineTo(RIGHT, ruleY).lineWidth(1.2).strokeColor(C.brand).stroke();
    doc.y = ruleY + 12;
};

const drawPatientStrip = (doc: PdfDoc, data: PrescriptionPdfData) => {
    const { patient } = data;
    const top = doc.y;
    const height = 40;
    doc.roundedRect(M, top, CONTENT_WIDTH, height, 8).fill(SOFT.card);

    const age = ageFrom(patient.dateOfBirth, data.visit.expectedTime);
    const sex = titleCase(patient.gender);
    const cells: [string, string, number][] = [
        ["Patient", patient.name, 1.6],
        ["Age / Sex", [age !== null ? `${age} yrs` : null, sex || null].filter(Boolean).join(" · ") || "—", 0.9],
        ["Blood", patient.bloodGroup ? BLOOD_GROUP[patient.bloodGroup] ?? patient.bloodGroup : "—", 0.55],
        ["Weight", patient.weight || "—", 0.65],
        ["Phone", patient.phone || "—", 1],
        ["Token", data.visit.tokenCode || "—", 1.3],
    ];
    const pad = 12;
    const unit = (CONTENT_WIDTH - pad * 2) / cells.reduce((sum, [, , w]) => sum + w, 0);
    let x = M + pad;
    cells.forEach(([key, value, weight]) => {
        const width = unit * weight;
        caption(doc, key, x, top + 8);
        doc.font("Helvetica-Bold").fontSize(9.5);
        const size = Math.max(6.5, Math.min(9.5, (9.5 * (width - 8)) / Math.max(doc.widthOfString(value), 1)));
        doc.fontSize(size).fillColor(C.ink).text(value, x, top + 20 + (9.5 - size) / 2, { lineBreak: false });
        x += width;
    });
    doc.y = top + height + 8;

    // Health notes: allergies get a full-width alert, other conditions a quiet line.
    if (patient.hasAllergies) {
        const y = doc.y;
        doc.roundedRect(M, y, CONTENT_WIDTH, 22, 6).fill(SOFT.redBg);
        doc.roundedRect(M, y, 4, 22, 2).fill(SOFT.redText);
        doc.font("Helvetica-Bold").fontSize(8.5).fillColor(SOFT.redText).text("ALLERGY ALERT", M + 12, y + 7, { lineBreak: false });
        doc.font("Helvetica").fontSize(8.5)
            .text("The patient has reported allergies. Confirm before dispensing or substituting any medicine.", M + 92, y + 7, { lineBreak: false });
        doc.y = y + 28;
    }
    const conditions = [
        patient.hasDiabetes && "Diabetic",
        patient.smokingStatus && "Smoker",
        patient.gender === "FEMALE" && patient.pregnancyStatus && "Pregnant",
    ].filter(Boolean) as string[];
    if (conditions.length) {
        caption(doc, "Health notes", M, doc.y + 4.5);
        let cx = M + 70;
        conditions.forEach((text) => {
            cx += pill(doc, text, cx, doc.y, { border: SOFT.amberText, fg: SOFT.amberText, size: 7 }) + 5;
        });
        doc.y += 22;
    }
    doc.y += 8;
};

/** "Take 1 tablet in the morning and at night, after meals, for 30 days." */
export const medicineSentence = (m: PrescriptionMedicineLine) => {
    const times = [m.morning && "in the morning", m.noon && "at noon", m.night && "at night"].filter(Boolean) as string[];
    const when = times.length === 0
        ? "only when needed"
        : times.length === 1 ? times[0] : `${times.slice(0, -1).join(", ")} and ${times[times.length - 1]}`;
    const meal = m.mealTiming === "BEFORE_MEAL" ? "before meals" : "after meals";
    const duration = !m.duration
        ? ""
        : /^continu/i.test(m.duration) ? ", and keep taking it until your doctor says otherwise"
            : /^\d/.test(m.duration) ? `, for ${m.duration}` : `, ${m.duration}`;
    return `Take ${m.dosage || "it"} ${when}, ${meal}${duration}.`;
};

const COL = {
    idx: { x: M, w: 24 },
    med: { x: M + 26, w: 232 },
    morning: { x: M + 262, w: 40 },
    noon: { x: M + 302, w: 40 },
    night: { x: M + 342, w: 40 },
    meal: { x: M + 388, w: 64 },
    dur: { x: M + 456, w: CONTENT_WIDTH - 456 },
};

const drawMedicineHeader = (doc: PdfDoc) => {
    const y = doc.y;
    doc.moveTo(M, y + 18).lineTo(RIGHT, y + 18).lineWidth(0.8).strokeColor(C.ink).stroke();
    const ty = y + 6;
    caption(doc, "#", COL.idx.x + 9, ty, C.ink);
    caption(doc, "Medicine", COL.med.x, ty, C.ink);
    ([["Morn", COL.morning], ["Noon", COL.noon], ["Night", COL.night]] as const).forEach(([text, col]) => {
        doc.font("Helvetica-Bold").fontSize(7).fillColor(C.ink)
            .text(text.toUpperCase(), col.x, ty, { width: col.w, align: "center", characterSpacing: 0.8, lineBreak: false });
    });
    caption(doc, "Meal", COL.meal.x, ty, C.ink);
    caption(doc, "Duration", COL.dur.x, ty, C.ink);
    doc.y = y + 22;
};

/** Filled circle with "1" when the dose is taken at that time; a dash when not. Reads fine in greyscale. */
const doseCell = (doc: PdfDoc, on: boolean, col: { x: number; w: number }, y: number) => {
    const cx = col.x + col.w / 2;
    if (on) {
        doc.circle(cx, y + 8, 8).fill(C.brand);
        doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#ffffff").text("1", cx - 8, y + 4.5, { width: 16, align: "center", lineBreak: false });
    } else {
        doc.moveTo(cx - 4, y + 8).lineTo(cx + 4, y + 8).lineWidth(1).strokeColor("#94a3b8").stroke();
    }
};

const drawMedicines = (doc: PdfDoc, medicines: PrescriptionMedicineLine[]) => {
    if (!medicines.length) return;
    if (doc.y + 90 > BOTTOM_LIMIT) newPage(doc);
    sectionTitle(doc, "Medicines", medicines.length);
    drawMedicineHeader(doc);

    medicines.forEach((m, index) => {
        const sentence = medicineSentence(m);
        doc.font("Helvetica-Bold").fontSize(10.5);
        const nameHeight = doc.heightOfString(m.name, { width: COL.med.w });
        doc.font("Helvetica").fontSize(8.5);
        const sentenceHeight = doc.heightOfString(sentence, { width: COL.med.w }) + 2;
        const noteHeight = m.notes ? doc.font("Helvetica-Oblique").fontSize(8.5).heightOfString(m.notes, { width: COL.med.w }) + 2 : 0;
        const rowHeight = Math.max(nameHeight + sentenceHeight + noteHeight, 22) + 14;

        if (doc.y + rowHeight > BOTTOM_LIMIT) {
            newPage(doc);
            drawMedicineHeader(doc);
        }
        const y = doc.y;
        const cy = y + 7;

        doc.font("Helvetica-Bold").fontSize(9).fillColor(C.brandDark).text(`${index + 1}.`, COL.idx.x + 4, cy + 1.5, { width: 18, lineBreak: false });
        doc.font("Helvetica-Bold").fontSize(10.5).fillColor(C.ink).text(m.name, COL.med.x, cy, { width: COL.med.w });
        doc.font("Helvetica").fontSize(8.5).fillColor(C.muted).text(sentence, COL.med.x, doc.y + 2, { width: COL.med.w });
        if (m.notes) doc.font("Helvetica-Oblique").fontSize(8.5).fillColor(C.brandDark).text(m.notes, COL.med.x, doc.y + 2, { width: COL.med.w });

        if (m.morning || m.noon || m.night) {
            doseCell(doc, m.morning, COL.morning, cy);
            doseCell(doc, m.noon, COL.noon, cy);
            doseCell(doc, m.night, COL.night, cy);
        } else {
            pill(doc, "When needed", COL.morning.x + 10, cy, { border: SOFT.amberText, fg: SOFT.amberText, width: 100, size: 7 });
        }

        pill(doc, m.mealTiming === "BEFORE_MEAL" ? "Before" : "After", COL.meal.x, cy, m.mealTiming === "BEFORE_MEAL"
            ? { border: SOFT.amberText, fg: SOFT.amberText, width: 52, size: 7 }
            : { border: C.brand, fg: C.brandDark, width: 52, size: 7 });

        doc.font("Helvetica-Bold").fontSize(9.5).fillColor(m.duration ? C.ink : C.muted)
            .text(m.duration || "—", COL.dur.x, cy + 3, { width: COL.dur.w });

        const bottom = y + rowHeight;
        doc.moveTo(M, bottom).lineTo(RIGHT, bottom).lineWidth(0.5).strokeColor(SOFT.border).stroke();
        doc.y = bottom;
    });
    doc.y += 16;
};

const drawTests = (doc: PdfDoc, tests: PrescriptionTestLine[]) => {
    if (!tests.length) return;
    if (doc.y + 60 > BOTTOM_LIMIT) newPage(doc);
    sectionTitle(doc, "Tests", tests.length);

    const gap = 8;
    const perRow = 3;
    const width = (CONTENT_WIDTH - gap * (perRow - 1)) / perRow;
    const textWidth = width - 26;
    for (let i = 0; i < tests.length; i += perRow) {
        const row = tests.slice(i, i + perRow);
        const rowHeight = Math.max(...row.map((t) => {
            const name = doc.font("Helvetica-Bold").fontSize(9.5).heightOfString(t.name, { width: textWidth });
            const notes = t.notes ? doc.font("Helvetica").fontSize(8).heightOfString(t.notes, { width: textWidth }) + 1 : 0;
            return name + notes;
        })) + 4;
        if (doc.y + rowHeight > BOTTOM_LIMIT) newPage(doc);
        const y = doc.y;
        row.forEach((t, j) => {
            const x = M + j * (width + gap);
            doc.roundedRect(x, y + 1, 9, 9, 2).lineWidth(0.9).strokeColor(C.brand).stroke();
            doc.font("Helvetica-Bold").fontSize(9.5).fillColor(C.ink).text(t.name, x + 16, y, { width: textWidth });
            if (t.notes) doc.font("Helvetica").fontSize(8).fillColor(C.muted).text(t.notes, x + 16, doc.y + 1, { width: textWidth });
        });
        doc.y = y + rowHeight + 6;
    }
    doc.y += 10;
};

const drawAdviceAndFollowUp = (doc: PdfDoc, data: PrescriptionPdfData) => {
    const adviceLines = (data.advice ?? "")
        .replace(/\r\n/g, "\n").split("\n")
        .map((line) => line.replace(/^\s*(?:\d{1,2}[.)]|[-*•])\s*/, "").trim())
        .filter(Boolean);
    if (!adviceLines.length && !data.followUpDate) return;

    const followWidth = data.followUpDate ? (adviceLines.length ? 150 : CONTENT_WIDTH) : 0;
    const gap = adviceLines.length && data.followUpDate ? 12 : 0;
    const adviceWidth = adviceLines.length ? CONTENT_WIDTH - (data.followUpDate ? followWidth : 0) - gap : 0;

    doc.font("Helvetica").fontSize(9.5);
    const adviceHeight = adviceLines.length
        ? 28 + adviceLines.reduce((sum, line) => sum + doc.heightOfString(line, { width: adviceWidth - 36 }) + 3, 0)
        : 0;
    const height = Math.max(adviceHeight, data.followUpDate ? 58 : 0);
    if (doc.y + height + 20 > BOTTOM_LIMIT) newPage(doc);
    const y = doc.y;

    if (adviceLines.length) {
        doc.roundedRect(M, y, adviceWidth, height, 8).fill(SOFT.card);
        caption(doc, "Advice", M + 12, y + 10, C.brandDark);
        let ly = y + 24;
        adviceLines.forEach((line) => {
            doc.circle(M + 16, ly + 5, 1.8).fill(C.brand);
            doc.font("Helvetica").fontSize(9.5).fillColor(C.ink).text(line, M + 24, ly, { width: adviceWidth - 36 });
            ly = doc.y + 3;
        });
    }

    if (data.followUpDate) {
        const x = M + adviceWidth + gap;
        doc.roundedRect(x, y, followWidth, height, 8).lineWidth(1.2).strokeColor(C.brand).stroke();
        caption(doc, "Next visit", x + 12, y + 10, C.brandDark);
        doc.font("Helvetica-Bold").fontSize(14).fillColor(C.brandDark).text(fmtDate(data.followUpDate), x + 12, y + 22, { width: followWidth - 24, lineBreak: false });
        const days = Math.round((new Date(data.followUpDate).getTime() - new Date(data.visit.expectedTime).getTime()) / 86_400_000);
        doc.font("Helvetica").fontSize(8.5).fillColor(C.ink)
            .text(`${fmtWeekday(data.followUpDate)}${days > 0 ? ` · in ${days} day${days === 1 ? "" : "s"}` : ""}`, x + 12, y + 40, { width: followWidth - 24 });
    }

    doc.y = y + height + 8;
};

const drawSignature = (doc: PdfDoc, data: PrescriptionPdfData) => {
    const blockHeight = 44;
    const pinned = BOTTOM_LIMIT - blockHeight;
    if (doc.y + 4 > pinned) newPage(doc);
    // Sits at the foot of the last page, where a doctor signs.
    const y = Math.max(doc.y + 4, pinned);
    const sigWidth = 180;
    const sigX = RIGHT - sigWidth;

    doc.moveTo(sigX + 10, y + 16).lineTo(RIGHT - 10, y + 16).lineWidth(0.8).strokeColor(C.ink).stroke();
    doc.font("Helvetica-Bold").fontSize(10).fillColor(C.ink).text(withTitle(data.doctor.name), sigX, y + 21, { width: sigWidth, align: "center" });
    if (data.doctor.registrationNumber) {
        doc.font("Helvetica").fontSize(8).fillColor(C.muted).text(`Reg. No. ${data.doctor.registrationNumber}`, sigX, doc.y + 1, { width: sigWidth, align: "center" });
    }

    const infoWidth = sigX - M - 30;
    doc.font("Helvetica").fontSize(8).fillColor(C.muted)
        .text(`Visit ${fmtDate(data.visit.expectedTime)}, ${fmtTime(data.visit.expectedTime)} · issued ${fmtDateTime(data.issuedAt)} via ${clinicInfo.name}`
            + `${data.revisedAt ? ` · revised ${fmtDateTime(data.revisedAt)}` : ""}.`, M, y + 14, { width: infoWidth })
        .text("Take medicines exactly as prescribed and finish the full course. Bring this prescription and your test reports to your next visit.", M, doc.y + 3, { width: infoWidth });
};

/** Renders a print-friendly prescription: letterhead, patient strip, dosing chart, tests, advice and next visit. */
export const generatePrescriptionPDF = (data: PrescriptionPdfData): Promise<Buffer> =>
    renderPdf(
        {
            title: `Prescription ${data.prescriptionNumber}`,
            subject: `Prescription for ${data.patient.name} by ${withTitle(data.doctor.name)}`,
            footer: `${data.prescriptionNumber} · ${data.patient.name} · Do not change or stop any medicine without consulting your doctor.`,
        },
        (doc) => {
            drawHeader(doc, data);
            drawPatientStrip(doc, data);
            drawMedicines(doc, data.medicines);
            drawTests(doc, data.tests);
            drawAdviceAndFollowUp(doc, data);
            drawSignature(doc, data);
        },
    );

interface PrescriptionOverrides {
    /** The transaction the prescription is being written in, so uncommitted changes are visible. */
    db?: Prisma.TransactionClient;
    revisedAt?: Date;
}

/** Loads a prescription with its doctor, patient, visit, medicines and tests, and renders the PDF. */
export const buildPrescriptionPdf = async (prescriptionId: string, overrides: PrescriptionOverrides = {}) => {
    const db = overrides.db ?? prisma;
    const prescription = await db.prescription.findUniqueOrThrow({
        where: { id: prescriptionId },
        include: {
            appointment: { select: { expectedTime: true, tokenCode: true } },
            patient: { include: { patientHealthData: true } },
            doctor: { include: { specialties: { include: { specialty: { select: { title: true } } } } } },
            medicines: { orderBy: { sortOrder: "asc" } },
            tests: { orderBy: { sortOrder: "asc" } },
        },
    });
    const { doctor, patient, appointment } = prescription;
    const health = patient.patientHealthData;

    return generatePrescriptionPDF({
        prescriptionNumber: documentNumber("RX", prescription.createdAt, prescription.id),
        issuedAt: prescription.createdAt,
        revisedAt: overrides.revisedAt ?? null,
        doctor: {
            name: doctor.name,
            qualification: doctor.qualification,
            designation: doctor.designation,
            specialties: doctor.specialties.map((s) => s.specialty.title),
            registrationNumber: doctor.registrationNumber,
            workplace: doctor.currentWorkingPlace,
        },
        patient: {
            id: patient.id,
            name: patient.name,
            phone: patient.contactNumber,
            gender: health?.gender,
            dateOfBirth: health?.dateOfBirth,
            bloodGroup: health?.bloodGroup,
            height: health?.height,
            weight: health?.weight,
            hasAllergies: health?.hasAllergies,
            hasDiabetes: health?.hasDiabetes,
            smokingStatus: health?.smokingStatus,
            pregnancyStatus: health?.pregnancyStatus,
        },
        visit: appointment,
        medicines: prescription.medicines,
        tests: prescription.tests,
        advice: prescription.instructions,
        followUpDate: prescription.followUpDate,
    });
};
