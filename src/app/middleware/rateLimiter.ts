import { Request } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";

/*
 * Limits for the endpoints attackers try to brute force (passwords, 6-digit codes).
 *
 * Most requests reach the API from the Next.js server, so every user shares that server's IP.
 * The auth limits are therefore counted per email address (plus IP), so one person hammering an
 * account is stopped without locking out everyone else. Requests without an email fall back to IP.
 */

const emailOf = (req: Request) => {
    // Signed-in requests (e.g. change password) use the account's email.
    const email = req.user?.email ?? (req.body as { email?: unknown } | undefined)?.email;
    return typeof email === "string" && email.trim() ? email.trim().toLowerCase() : null;
};

const emailKey = (req: Request) => {
    const ip = ipKeyGenerator(req.ip ?? "unknown");
    const email = emailOf(req);
    return email ? `${email}|${ip}` : ip;
};

const limiter = (windowMinutes: number, limit: number, message: string, keyGenerator = emailKey) =>
    rateLimit({
        windowMs: windowMinutes * 60 * 1000,
        limit,
        keyGenerator,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        // Same shape as every other API error, so the frontend shows the message.
        handler: (_req, res, _next, options) => {
            res.status(options.statusCode).json({ success: false, message, errorSources: [{ path: "", message }] });
        },
    });

/** Sign-in: 10 attempts per 15 minutes for one account. */
export const loginLimiter = limiter(15, 10, "Too many sign-in attempts. Please wait 15 minutes and try again.");

/** Codes and password resets: 5 per 15 minutes for one account (a 6-digit code must not be guessable). */
export const codeLimiter = limiter(15, 5, "Too many attempts. Please wait 15 minutes and try again.");

/** New accounts: 5 per hour for one email address. */
export const registerLimiter = limiter(60, 5, "Too many sign-up attempts. Please try again later.");

/** Everything else: a generous per-IP ceiling that only stops floods. */
export const apiLimiter = limiter(1, 600, "Too many requests. Please slow down.", (req) => ipKeyGenerator(req.ip ?? "unknown"));
