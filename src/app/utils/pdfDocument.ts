import PDFDocument from "pdfkit";
import { envVars } from "../config/env";
import { APP_TIME_ZONE } from "./clinicTime";

export type PdfDoc = PDFKit.PDFDocument;

/** Letterhead details. Address and phone print only when set in the environment. */
const websiteFromEnv = () => {
    const raw = process.env.CLINIC_WEBSITE || envVars.FRONTEND_URL || "";
    try {
        const url = new URL(raw);
        // A localhost address means nothing on a printed document.
        return ["localhost", "127.0.0.1"].includes(url.hostname) ? null : url.host;
    } catch {
        return null;
    }
};

export const clinicInfo = {
    name: process.env.CLINIC_NAME || "Queueless",
    tagline: "Healthcare & Diagnostic Services",
    email: process.env.CLINIC_EMAIL || "support@queueless.app",
    phone: process.env.CLINIC_PHONE || null,
    address: process.env.CLINIC_ADDRESS || null,
    website: websiteFromEnv(),
};

export const PDF_COLORS = {
    brand: "#0f766e",
    brandDark: "#134e4a",
    brandLight: "#f0fdfa",
    ink: "#0f172a",
    muted: "#64748b",
    line: "#cbd5e1",
    zebra: "#f8fafc",
    paid: "#047857",
    unpaid: "#b45309",
    refunded: "#6d28d9",
};

export const PAGE = { width: 595.28, height: 841.89, margin: 42 };
export const CONTENT_WIDTH = PAGE.width - PAGE.margin * 2;

// ---- formatting (always in clinic time) ----

const fmt = (options: Intl.DateTimeFormatOptions) => (date: Date | string) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: APP_TIME_ZONE, ...options }).format(new Date(date));

export const fmtDate = fmt({ day: "2-digit", month: "short", year: "numeric" });
export const fmtTime = (date: Date | string) =>
    new Intl.DateTimeFormat("en-US", { timeZone: APP_TIME_ZONE, hour: "numeric", minute: "2-digit" }).format(new Date(date));
export const fmtDateTime = (date: Date | string) => `${fmtDate(date)}, ${fmtTime(date)}`;
export const fmtWeekday = fmt({ weekday: "long" });

export const fmtMoney = (amount: number) =>
    `BDT ${amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Readable document number: PREFIX-YYYYMMDD-XXXXXX (date in clinic time, tail of the record id). */
export const documentNumber = (prefix: string, date: Date, id: string) => {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: APP_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" })
        .format(date)
        .replace(/-/g, "");
    return `${prefix}-${parts}-${id.replace(/-/g, "").slice(-6).toUpperCase()}`;
};

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve",
    "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

const belowHundred = (n: number) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? `-${ONES[n % 10]}` : ""}`);
const belowThousand = (n: number) =>
    [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : "", n % 100 ? belowHundred(n % 100) : ""].filter(Boolean).join(" ");

/** "Seven Hundred Taka Only", in the Bangladeshi system (lakh, crore). */
export const amountInWords = (amount: number) => {
    const taka = Math.floor(amount);
    const paisa = Math.round((amount - taka) * 100);
    const words = (n: number): string => {
        if (n === 0) return "Zero";
        const parts: string[] = [];
        const crore = Math.floor(n / 10_000_000);
        const lakh = Math.floor((n % 10_000_000) / 100_000);
        const thousand = Math.floor((n % 100_000) / 1000);
        const rest = n % 1000;
        if (crore) parts.push(`${words(crore)} Crore`);
        if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
        if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
        if (rest) parts.push(belowThousand(rest));
        return parts.join(" ");
    };
    return `${words(taka)} Taka${paisa ? ` and ${belowHundred(paisa)} Paisa` : ""} Only`;
};

export const ageFrom = (dateOfBirth?: Date | null, on: Date = new Date()) => {
    if (!dateOfBirth) return null;
    const dob = new Date(dateOfBirth);
    let age = on.getFullYear() - dob.getFullYear();
    if (on < new Date(on.getFullYear(), dob.getMonth(), dob.getDate())) age--;
    return age >= 0 ? age : null;
};

export const titleCase = (value?: string | null) =>
    value ? value.toLowerCase().replace(/(^|[\s_])\w/g, (m) => m.toUpperCase()).replace(/_/g, " ") : "";

// ---- drawing helpers ----

/** Small grey caption above a value. */
export const label = (doc: PdfDoc, text: string, x: number, y: number, width?: number) =>
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor(PDF_COLORS.muted).text(text.toUpperCase(), x, y, { width, characterSpacing: 0.6 });

/** A rotated rubber-stamp style status mark. */
export const stamp = (doc: PdfDoc, text: string, color: string, centerX: number, centerY: number) => {
    doc.save();
    doc.rotate(-14, { origin: [centerX, centerY] });
    doc.font("Helvetica-Bold").fontSize(22);
    const width = doc.widthOfString(text) + 28;
    const height = 38;
    doc.opacity(0.85).lineWidth(2.5).strokeColor(color)
        .roundedRect(centerX - width / 2, centerY - height / 2, width, height, 6).stroke();
    doc.lineWidth(0.8).roundedRect(centerX - width / 2 + 4, centerY - height / 2 + 4, width - 8, height - 8, 4).stroke();
    doc.fillColor(color).text(text, centerX - width / 2, centerY - 10, { width, align: "center", characterSpacing: 2 });
    doc.restore();
    doc.opacity(1);
};

/** Starts a new page when fewer than `needed` points are left above the footer area. */
export const ensureSpace = (doc: PdfDoc, needed: number) => {
    if (doc.y + needed > PAGE.height - PAGE.margin - 40) {
        doc.addPage();
        doc.y = PAGE.margin;
    }
};

interface RenderOptions {
    title: string;
    subject: string;
    /** Footer line printed on every page (page numbers are added). */
    footer: string;
}

/** Builds an A4 PDF in memory, adds a footer + "Page x of y" to every page, and returns the bytes. */
export const renderPdf = (options: RenderOptions, build: (doc: PdfDoc) => void): Promise<Buffer> =>
    new Promise((resolve, reject) => {
        try {
            const doc = new PDFDocument({
                size: "A4",
                margin: PAGE.margin,
                bufferPages: true,
                // Document language and title help screen readers and PDF viewers.
                lang: "en-US",
                displayTitle: true,
                info: { Title: options.title, Subject: options.subject, Author: clinicInfo.name, Creator: clinicInfo.name },
            });
            const chunks: Buffer[] = [];
            doc.on("data", (chunk) => chunks.push(chunk));
            doc.on("end", () => resolve(Buffer.concat(chunks)));
            doc.on("error", reject);

            build(doc);

            const range = doc.bufferedPageRange();
            for (let i = range.start; i < range.start + range.count; i++) {
                doc.switchToPage(i);
                // Writing inside the bottom margin would otherwise start a new page.
                const bottom = doc.page.margins.bottom;
                doc.page.margins.bottom = 0;
                const y = PAGE.height - PAGE.margin + 6;
                doc.moveTo(PAGE.margin, y - 8).lineTo(PAGE.width - PAGE.margin, y - 8).lineWidth(0.5).strokeColor(PDF_COLORS.line).stroke();
                doc.font("Helvetica").fontSize(7.5).fillColor(PDF_COLORS.muted)
                    .text(options.footer, PAGE.margin, y, { width: CONTENT_WIDTH - 70, lineBreak: false })
                    .text(`Page ${i - range.start + 1} of ${range.count}`, PAGE.width - PAGE.margin - 70, y, { width: 70, align: "right", lineBreak: false });
                doc.page.margins.bottom = bottom;
            }

            doc.end();
        } catch (error) {
            reject(error);
        }
    });
