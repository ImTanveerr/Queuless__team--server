/* eslint-disable @typescript-eslint/no-explicit-any */
import { toNodeHandler } from "better-auth/node";
import cookieParser from "cookie-parser";
import cors from "cors";
import crypto from "crypto";
import express, { Application, NextFunction, Request, Response } from "express";
import helmet from "helmet";
import cron from "node-cron";
import path from "path";
import qs from "qs";
import { envVars } from "./app/config/env";
import { auth } from "./app/lib/auth";
import { globalErrorHandler } from "./app/middleware/globalErrorHandler";
import { notFound } from "./app/middleware/notFound";
import { apiLimiter } from "./app/middleware/rateLimiter";
import { AppointmentService } from "./app/module/appointment/appointment.service";
import { PaymentController } from "./app/module/payment/payment.controller";
import { IndexRoutes } from "./app/routes";
import { sendDueReminders } from "./app/module/notification/notification.events";
import { NotificationService } from "./app/module/notification/notification.service";

const app: Application = express();
app.set("query parser", (str : string) => qs.parse(str));

app.set("view engine", "ejs");
app.set("views",path.resolve(process.cwd(), `src/app/templates`) )

// Behind a hosting proxy (Render, Railway…) the real client IP is in X-Forwarded-For.
if (envVars.NODE_ENV === "production") app.set("trust proxy", 1);

// Security headers. The only HTML page (the Google sign-in redirect) runs one inline script,
// allowed through a per-request nonce instead of 'unsafe-inline'.
app.use((_req: Request, res: Response, next: NextFunction) => {
    res.locals.cspNonce = crypto.randomBytes(16).toString("base64");
    next();
});
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            scriptSrc: ["'self'", (_req, res) => `'nonce-${(res as Response).locals.cspNonce}'`],
            connectSrc: ["'self'", envVars.BETTER_AUTH_URL],
        },
    },
    // The frontend runs on another origin and loads API responses.
    crossOriginResourcePolicy: { policy: "cross-origin" },
}));

app.post("/webhook", express.raw({ type: "application/json" }), PaymentController.handleStripeWebhookEvent)

app.use(cors({
    origin : [envVars.FRONTEND_URL, envVars.BETTER_AUTH_URL, "http://localhost:3000", "http://localhost:5000"],
    credentials : true,
    methods : ["GET", "POST", "PUT", "DELETE", "PATCH"],
    allowedHeaders : ["Content-Type", "Authorization"]
}))

app.use("/api/auth", toNodeHandler(auth))

// Enable URL-encoded form data parsing
app.use(express.urlencoded({ extended: true }));

// Middleware to parse JSON bodies
app.use(express.json());
app.use(cookieParser())
app.use(express.urlencoded({ extended: true }));

cron.schedule("*/25 * * * *", async () => {
    try {
        console.log("Running cron job to cancel unpaid appointments...");
        await AppointmentService.cancelUnpaidAppointments();
    } catch (error : any) {
        console.error("Error occurred while canceling unpaid appointments:", error.message);    
    }
})

// Serial reminders for patients and "session starts soon" for doctors (deduplicated, safe to re-run).
cron.schedule("*/5 * * * *", async () => {
    try {
        const sent = await sendDueReminders();
        if (sent) console.log(`Sent ${sent} reminder notification(s).`);
    } catch (error : any) {
        console.error("Error occurred while sending reminders:", error.message);
    }
})

// Daily at 03:30 server time: drop read notifications older than 90 days.
cron.schedule("30 3 * * *", async () => {
    try {
        await NotificationService.purgeOldNotifications();
    } catch (error : any) {
        console.error("Error occurred while purging old notifications:", error.message);
    }
})

app.use("/api/v1", apiLimiter, IndexRoutes);

// Basic route
app.get('/', async (req: Request, res: Response) => {
    res.status(201).json({
        success: true,
        message: 'API is working',
    })
});

app.use(globalErrorHandler)
app.use(notFound)


export default app;