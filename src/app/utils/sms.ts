/*
 * Text messages (SMS or WhatsApp) for reminders and queue alerts.
 *
 * Configured with environment variables, all optional:
 *   SMS_PROVIDER   off (default) | log | twilio
 *                  "log" prints the message instead of sending it (handy in development).
 *   SMS_CHANNEL    sms (default) | whatsapp
 *   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM
 *                  TWILIO_FROM is the sending number in +E.164 form (for WhatsApp, the
 *                  WhatsApp-enabled sender, without the "whatsapp:" prefix).
 *
 * sendText never throws: a failed text must not undo a booking or a status change.
 */

type Provider = "off" | "log" | "twilio";

const provider = (): Provider => {
    const value = (process.env.SMS_PROVIDER || "off").trim().toLowerCase();
    return value === "log" || value === "twilio" ? value : "off";
};

const channel = () => ((process.env.SMS_CHANNEL || "sms").trim().toLowerCase() === "whatsapp" ? "whatsapp" : "sms");

/** Whether texts are sent (or logged) at all, so callers can skip building them. */
export const isTextingEnabled = () => provider() !== "off";

/**
 * Bangladeshi mobile numbers as patients type them → +E.164.
 * "01712-345678", "8801712345678" and "+8801712345678" all become "+8801712345678".
 * Other numbers are accepted only when already in +E.164 form. Returns null when unusable.
 */
export const toE164 = (raw: string | null | undefined): string | null => {
    if (!raw) return null;
    const trimmed = raw.trim();
    const digits = trimmed.replace(/\D/g, "");
    if (/^01[3-9]\d{8}$/.test(digits)) return `+880${digits.slice(1)}`;
    if (/^8801[3-9]\d{8}$/.test(digits)) return `+${digits}`;
    if (trimmed.startsWith("+") && /^\d{8,15}$/.test(digits)) return `+${digits}`;
    return null;
};

/** Messages carry the clinic's name so they're recognisable out of context. */
const withBrand = (text: string) => `${process.env.CLINIC_NAME || "Queueless"}: ${text}`;

const sendViaTwilio = async (to: string, body: string) => {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const from = process.env.TWILIO_FROM;
    if (!sid || !token || !from) {
        console.error("SMS_PROVIDER is twilio but TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN or TWILIO_FROM is missing.");
        return false;
    }
    const prefix = channel() === "whatsapp" ? "whatsapp:" : "";
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
        method: "POST",
        headers: {
            Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`,
            "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ To: `${prefix}${to}`, From: `${prefix}${from}`, Body: body }),
        signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
        const detail = await response.text().catch(() => "");
        console.error(`Twilio rejected a ${channel()} message (${response.status}): ${detail.slice(0, 200)}`);
        return false;
    }
    return true;
};

/** Sends one text. Resolves to true when it was sent (or logged), false otherwise. */
export const sendText = async (rawNumber: string | null | undefined, text: string): Promise<boolean> => {
    const mode = provider();
    if (mode === "off") return false;

    const to = toE164(rawNumber);
    if (!to) return false;
    const body = withBrand(text);

    try {
        if (mode === "log") {
            // Mask the number: logs shouldn't collect patients' phone numbers.
            console.log(`[${channel()} → ${to.slice(0, 6)}…${to.slice(-2)}] ${body}`);
            return true;
        }
        return await sendViaTwilio(to, body);
    } catch (error) {
        console.error(`Couldn't send a ${channel()} message:`, (error as Error).message);
        return false;
    }
};
