/* eslint-disable @typescript-eslint/no-explicit-any */
import status from "http-status";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../../generated/prisma/client";
import { NotificationLevel, NotificationType, PaymentMethod, PaymentStatus } from "../../../generated/prisma/enums";
import { envVars } from "../../config/env";
import { stripe } from "../../config/stripe.config";
import AppError from "../../errorHelpers/AppError";
import { IRequestUser } from "../../interfaces/requestUser.interface";
import { prisma } from "../../lib/prisma";
import { NotificationService } from "../notification/notification.service";
import { IDiagnosticTestPayload, IPrescribedTestInput, IResolvedPrescribedTest } from "./diagnostic.interface";
import { emailTestInvoice } from "./diagnostic.utils";

type Db = Prisma.TransactionClient | typeof prisma;

const toStripeAmount = (amount: number) => Math.round(amount * 100);
const PATIENT_PAGE = "/dashboard/diagnostics";

// ---------------------------------------------------------------- catalog (admin)

/**
 * GET /diagnostics/tests — the catalog. Doctors and patients only see active tests; admins see all,
 * with how many prescriptions use each one. Optional ?searchTerm= and ?category=.
 */
const getTests = async (user: IRequestUser, query: { searchTerm?: string; category?: string; isActive?: string }) => {
    const isAdmin = user.role === "ADMIN" || user.role === "SUPER_ADMIN";
    const searchTerm = query.searchTerm?.trim();

    const where: Prisma.DiagnosticTestWhereInput = {
        ...(isAdmin
            ? query.isActive === "true" ? { isActive: true } : query.isActive === "false" ? { isActive: false } : {}
            : { isActive: true }),
        ...(query.category ? { category: { equals: query.category, mode: "insensitive" } } : {}),
        ...(searchTerm
            ? {
                OR: [
                    { name: { contains: searchTerm, mode: "insensitive" } },
                    { category: { contains: searchTerm, mode: "insensitive" } },
                ],
            }
            : {}),
    };

    return prisma.diagnosticTest.findMany({
        where,
        orderBy: [{ category: "asc" }, { name: "asc" }],
        ...(isAdmin ? { include: { _count: { select: { prescriptionTests: true } } } } : {}),
    });
};

/** Test names are unique regardless of case ("cbc" and "CBC" are the same test). */
const assertNameFree = async (name: string, exceptId?: string) => {
    const clash = await prisma.diagnosticTest.findFirst({
        where: { name: { equals: name, mode: "insensitive" }, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
        select: { id: true },
    });
    if (clash) {
        throw new AppError(status.CONFLICT, `A test named "${name}" already exists`);
    }
};

const createTest = async (payload: IDiagnosticTestPayload) => {
    await assertNameFree(payload.name);
    return prisma.diagnosticTest.create({ data: payload });
};

/**
 * Price changes apply to new prescriptions and to tests not paid for yet (unpaid totals are
 * recalculated), never to what a patient has already paid.
 */
const updateTest = async (id: string, payload: Partial<IDiagnosticTestPayload>) => {
    const existing = await prisma.diagnosticTest.findUnique({ where: { id } });
    if (!existing) {
        throw new AppError(status.NOT_FOUND, "Test not found");
    }
    if (payload.name && payload.name.toLowerCase() !== existing.name.toLowerCase()) {
        await assertNameFree(payload.name, id);
    }

    return prisma.$transaction(async (tx) => {
        const updated = await tx.diagnosticTest.update({ where: { id }, data: payload });

        if (payload.price !== undefined && payload.price !== existing.price) {
            // Unpaid prescriptions that include this test now charge the new price.
            const unpaid = await tx.prescriptionTest.findMany({
                where: {
                    diagnosticTestId: id,
                    prescription: { OR: [{ diagnosticPayment: null }, { diagnosticPayment: { status: PaymentStatus.UNPAID } }] },
                },
                select: { id: true, prescriptionId: true },
            });
            if (unpaid.length) {
                await tx.prescriptionTest.updateMany({ where: { id: { in: unpaid.map((t) => t.id) } }, data: { price: payload.price } });
                for (const prescriptionId of new Set(unpaid.map((t) => t.prescriptionId))) {
                    await syncTestPayment(tx, prescriptionId);
                }
            }
        }
        return updated;
    });
};

/** Tests already on prescriptions can't be deleted (that would rewrite medical records); deactivate them instead. */
const deleteTest = async (id: string) => {
    const test = await prisma.diagnosticTest.findUnique({
        where: { id },
        include: { _count: { select: { prescriptionTests: true } } },
    });
    if (!test) {
        throw new AppError(status.NOT_FOUND, "Test not found");
    }
    if (test._count.prescriptionTests > 0) {
        throw new AppError(
            status.CONFLICT,
            `"${test.name}" is on ${test._count.prescriptionTests} prescription(s), so it can't be deleted. Deactivate it instead.`,
        );
    }
    await prisma.diagnosticTest.delete({ where: { id } });
    return null;
};

// ---------------------------------------------------------------- prescribing (doctor)

/**
 * Turns the doctor's picks into rows for the prescription: each test must be in the catalog and
 * active. A test that was already on this prescription may stay even if it was deactivated since.
 * When the doctor adds no note, the test's preparation (e.g. "Fasting 10–12 hours") is used.
 */
const resolvePrescribedTests = async (
    inputs: IPrescribedTestInput[],
    keepInactiveIds: string[] = [],
): Promise<IResolvedPrescribedTest[]> => {
    if (!inputs.length) return [];

    const ids = [...new Set(inputs.map((t) => t.diagnosticTestId))];
    if (ids.length !== inputs.length) {
        throw new AppError(status.BAD_REQUEST, "Each test can only be added once");
    }

    const catalog = await prisma.diagnosticTest.findMany({ where: { id: { in: ids } } });
    const byId = new Map(catalog.map((t) => [t.id, t]));

    return inputs.map((input) => {
        const test = byId.get(input.diagnosticTestId);
        if (!test) {
            throw new AppError(status.BAD_REQUEST, "One of the selected tests no longer exists. Please pick it again.");
        }
        if (!test.isActive && !keepInactiveIds.includes(test.id)) {
            throw new AppError(status.BAD_REQUEST, `"${test.name}" is no longer offered. Please choose another test.`);
        }
        return {
            diagnosticTestId: test.id,
            name: test.name,
            price: test.price,
            notes: input.notes?.trim() || test.preparation || null,
        };
    });
};

/** Prescription rows for resolved tests, in the doctor's order. */
const prescribedTestRows = (tests: IResolvedPrescribedTest[]) =>
    tests.map((test, index) => ({
        diagnosticTestId: test.diagnosticTestId,
        name: test.name,
        price: test.price,
        notes: test.notes,
        sortOrder: index,
    }));

type ExistingTest = { id: string; diagnosticTestId: string | null; reportUrl: string | null };

/**
 * Editing a prescription's tests: tests that stay are updated in place (keeping their id, lab
 * progress and report), new ones are created and removed ones deleted. Also returns the report
 * files of removed tests, to delete once the change is saved.
 */
const diffTestRows = (rows: ReturnType<typeof prescribedTestRows>, previous: ExistingTest[]) => {
    const byTest = new Map(previous.filter((p) => p.diagnosticTestId).map((p) => [p.diagnosticTestId, p]));
    const update: { where: { id: string }; data: { name: string; price: number; notes: string | null; sortOrder: number } }[] = [];
    const create: typeof rows = [];
    const keptRowIds = new Set<string>();

    for (const row of rows) {
        const old = byTest.get(row.diagnosticTestId);
        if (old) {
            keptRowIds.add(old.id);
            update.push({ where: { id: old.id }, data: { name: row.name, price: row.price, notes: row.notes, sortOrder: row.sortOrder } });
        } else {
            create.push(row);
        }
    }
    const removed = previous.filter((p) => !keptRowIds.has(p.id));
    return {
        nested: { deleteMany: { id: { in: removed.map((r) => r.id) } }, update, create },
        orphanedReports: removed.map((r) => r.reportUrl).filter((url): url is string => !!url),
    };
};

/**
 * Keeps the prescription's test payment in step with its tests: creates or updates the unpaid
 * amount, or removes the unpaid payment when no payable tests are left. Never touches a paid one.
 * Returns the Stripe session to close if the amount changed while a checkout was open.
 */
const syncTestPayment = async (db: Db, prescriptionId: string): Promise<string | null> => {
    const prescription = await db.prescription.findUniqueOrThrow({
        where: { id: prescriptionId },
        select: { patientId: true, tests: { select: { price: true } }, diagnosticPayment: true },
    });
    const payment = prescription.diagnosticPayment;
    if (payment && payment.status !== PaymentStatus.UNPAID) return null;

    const amount = Math.round(prescription.tests.reduce((sum, t) => sum + (t.price ?? 0), 0) * 100) / 100;

    if (amount <= 0) {
        if (payment) await db.diagnosticPayment.delete({ where: { id: payment.id } });
        return payment?.stripeSessionId ?? null;
    }
    if (!payment) {
        await db.diagnosticPayment.create({
            data: { prescriptionId, patientId: prescription.patientId, amount, transactionId: uuidv7() },
        });
        return null;
    }
    if (payment.amount !== amount) {
        await db.diagnosticPayment.update({ where: { id: payment.id }, data: { amount, stripeSessionId: null } });
        return payment.stripeSessionId;
    }
    return null;
};

/** Best effort: closes an outdated checkout so the patient can't pay an old total. */
const expireCheckout = async (sessionId: string | null) => {
    if (!sessionId) return;
    try {
        const session = await stripe.checkout.sessions.retrieve(sessionId);
        if (session.status === "open") await stripe.checkout.sessions.expire(sessionId);
    } catch (error) {
        console.error(`Couldn't close checkout ${sessionId}:`, (error as Error).message);
    }
};

/** True when the doctor's new list is the same set of tests as before. */
const sameTests = (before: { diagnosticTestId: string | null; name: string }[], after: IResolvedPrescribedTest[]) => {
    const keyOf = (t: { diagnosticTestId: string | null; name: string }) => t.diagnosticTestId ?? `name:${t.name.toLowerCase()}`;
    const a = before.map(keyOf).sort().join("|");
    const b = after.map(keyOf).sort().join("|");
    return a === b;
};

// ---------------------------------------------------------------- patient: view and pay

const orderInclude = {
    doctor: { select: { name: true, designation: true, profilePhoto: true } },
    appointment: { select: { expectedTime: true, tokenCode: true } },
    tests: {
        orderBy: { sortOrder: "asc" as const },
        select: {
            id: true, name: true, notes: true, price: true,
            status: true, sampleCollectedAt: true, reportReadyAt: true, reportName: true, reportUrl: true,
            diagnosticTest: { select: { category: true, description: true, preparation: true } },
        },
    },
    diagnosticPayment: {
        select: {
            id: true, amount: true, status: true, method: true, paidAt: true, transactionId: true, updatedAt: true,
            createdAt: true, refundedAt: true, refundReason: true,
        },
    },
} satisfies Prisma.PrescriptionInclude;

type OrderRow = Prisma.PrescriptionGetPayload<{ include: typeof orderInclude }>;

const toOrder = (p: OrderRow) => {
    const priced = p.tests.filter((t) => t.price !== null);
    const total = Math.round(priced.reduce((sum, t) => sum + (t.price ?? 0), 0) * 100) / 100;
    return {
        prescriptionId: p.id,
        prescribedAt: p.createdAt,
        doctor: p.doctor,
        appointment: p.appointment,
        tests: p.tests.map((t) => ({
            id: t.id,
            name: t.name,
            notes: t.notes,
            price: t.price,
            category: t.diagnosticTest?.category ?? null,
            description: t.diagnosticTest?.description ?? null,
            status: t.status,
            sampleCollectedAt: t.sampleCollectedAt,
            reportReadyAt: t.reportReadyAt,
            // The report itself is opened through a short-lived link (see getReportViewUrl).
            hasReport: !!t.reportUrl,
            reportName: t.reportName,
        })),
        total,
        // Older prescriptions may contain free-text tests without a price: those are paid at the lab.
        unpricedCount: p.tests.length - priced.length,
        payment: p.diagnosticPayment,
        status: p.diagnosticPayment?.status ?? (total > 0 ? PaymentStatus.UNPAID : null),
    };
};

/** GET /diagnostics/my-tests — the patient's prescribed tests, grouped by prescription, newest first. */
const getMyTests = async (user: IRequestUser) => {
    const prescriptions = await prisma.prescription.findMany({
        where: { patient: { email: user.email }, tests: { some: {} } },
        orderBy: { createdAt: "desc" },
        include: orderInclude,
    });
    return prescriptions.map(toOrder);
};

/** POST /diagnostics/my-tests/:prescriptionId/checkout — a Stripe Checkout link for this prescription's tests. */
const createCheckout = async (user: IRequestUser, prescriptionId: string) => {
    const prescription = await prisma.prescription.findFirst({
        where: { id: prescriptionId, patient: { email: user.email } },
        include: { doctor: { select: { name: true } }, tests: { orderBy: { sortOrder: "asc" } } },
    });
    if (!prescription) {
        throw new AppError(status.NOT_FOUND, "Prescription not found");
    }

    // Recalculate from the tests right now, then read the payment that matches.
    const staleSession = await syncTestPayment(prisma, prescriptionId);
    await expireCheckout(staleSession);
    const payment = await prisma.diagnosticPayment.findUnique({ where: { prescriptionId } });

    if (!payment) {
        throw new AppError(status.BAD_REQUEST, "There's nothing to pay online for these tests");
    }
    if (payment.status === PaymentStatus.PAID) {
        throw new AppError(status.BAD_REQUEST, "These tests are already paid");
    }
    if (payment.status === PaymentStatus.REFUNDED) {
        throw new AppError(status.BAD_REQUEST, "This payment was refunded. Please contact the clinic.");
    }

    // Reuse an open checkout for the same amount instead of creating a new one each click.
    if (payment.stripeSessionId) {
        try {
            const open = await stripe.checkout.sessions.retrieve(payment.stripeSessionId);
            if (open.status === "open" && open.url && open.amount_total === toStripeAmount(payment.amount)) {
                return { paymentUrl: open.url };
            }
        } catch {
            // Fall through and create a fresh session.
        }
    }

    const doctorName = /^dr\.?\s/i.test(prescription.doctor.name) ? prescription.doctor.name : `Dr. ${prescription.doctor.name}`;
    const payable = prescription.tests.filter((t) => t.price !== null && t.price > 0);

    let session;
    try {
        session = await stripe.checkout.sessions.create({
            payment_method_types: ["card"],
            mode: "payment",
            customer_email: user.email,
            line_items: payable.map((test) => ({
                price_data: {
                    currency: "bdt",
                    product_data: { name: test.name, description: `Prescribed by ${doctorName}` },
                    unit_amount: toStripeAmount(test.price!),
                },
                quantity: 1,
            })),
            metadata: {
                kind: "DIAGNOSTIC",
                diagnosticPaymentId: payment.id,
                prescriptionId,
            },
            success_url: `${envVars.FRONTEND_URL}${PATIENT_PAGE}?session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${envVars.FRONTEND_URL}${PATIENT_PAGE}?payment=cancelled`,
        });
    } catch (error) {
        const message = (error as { message?: string }).message ?? "";
        throw new AppError(status.BAD_GATEWAY, /amount/i.test(message)
            ? "Stripe can't take a payment this small. Please pay at the lab instead."
            : "Couldn't start the payment right now. Please try again.");
    }

    await prisma.diagnosticPayment.update({
        where: { id: payment.id },
        data: { stripeSessionId: session.id, paymentGatewayData: { flow: "PAY_NOW", checkoutSessionId: session.id } },
    });

    return { paymentUrl: session.url };
};

/**
 * Records a paid diagnostic checkout. Shared by the Stripe webhook and the success-page check; only
 * the first call records it, so it's safe to run twice.
 */
const fulfillCheckout = async (session: any, eventId: string | null) => {
    const paymentId = session.metadata?.diagnosticPaymentId;
    if (!paymentId) {
        console.error("⚠️ Diagnostic checkout without a payment id");
        return { message: "Missing metadata" };
    }
    if (session.payment_status !== "paid") {
        return { message: `Payment ${session.payment_status}` };
    }

    const paidAt = new Date();
    const result = await prisma.diagnosticPayment.updateMany({
        where: { id: paymentId, status: PaymentStatus.UNPAID },
        data: {
            status: PaymentStatus.PAID,
            method: PaymentMethod.CARD,
            paidAt,
            // Record what Stripe actually charged.
            amount: typeof session.amount_total === "number" ? session.amount_total / 100 : undefined,
            stripeSessionId: session.id,
            paymentGatewayData: session,
            ...(eventId ? { stripeEventId: eventId } : {}),
        },
    });
    if (result.count === 0) {
        return { message: "Already recorded" };
    }

    const payment = await prisma.diagnosticPayment.findUnique({
        where: { id: paymentId },
        include: { patient: { select: { userId: true } }, prescription: { select: { _count: { select: { tests: true } } } } },
    });
    if (payment) {
        await NotificationService.notify({
            userId: payment.patient.userId,
            type: NotificationType.PAYMENT,
            level: NotificationLevel.SUCCESS,
            title: "Test payment received",
            message: `We received BDT ${payment.amount.toLocaleString("en-US")} for ${payment.prescription._count.tests} test(s). Show your prescription at the lab.`,
            link: PATIENT_PAGE,
        });
    }
    console.log(`✅ Diagnostic payment ${paymentId} recorded`);
    if (payment) await emailTestInvoice(payment.prescriptionId);
    return { message: "Payment paid" };
};

/** GET /diagnostics/verify-session/:sessionId — success page fallback when the webhook is slow or not set up. */
const verifySession = async (sessionId: string, user: IRequestUser) => {
    if (!sessionId?.startsWith("cs_")) {
        throw new AppError(status.BAD_REQUEST, "Invalid checkout session");
    }
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session.metadata?.kind !== "DIAGNOSTIC" || !session.metadata.prescriptionId) {
        throw new AppError(status.BAD_REQUEST, "This checkout isn't for diagnostic tests");
    }
    const prescription = await prisma.prescription.findFirst({
        where: { id: session.metadata.prescriptionId, patient: { email: user.email } },
        select: { id: true },
    });
    if (!prescription) {
        throw new AppError(status.NOT_FOUND, "Prescription not found");
    }

    if (session.payment_status === "paid") {
        await fulfillCheckout(session, null);
    }
    const payment = await prisma.diagnosticPayment.findUnique({
        where: { prescriptionId: prescription.id },
        select: { status: true, amount: true, paidAt: true },
    });
    return { prescriptionId: prescription.id, checkoutStatus: session.payment_status, payment };
};

// ---------------------------------------------------------------- admin: orders

/** GET /diagnostics/orders — every prescription with tests, newest first. ?status=PAID|UNPAID, ?searchTerm= patient/doctor/test. */
const getOrders = async (query: { status?: string; searchTerm?: string }) => {
    const searchTerm = query.searchTerm?.trim();
    const statusFilter: Prisma.PrescriptionWhereInput =
        query.status === "PAID" ? { diagnosticPayment: { status: PaymentStatus.PAID } }
            : query.status === "UNPAID" ? { diagnosticPayment: { status: PaymentStatus.UNPAID } }
                : query.status === "REFUNDED" ? { diagnosticPayment: { status: PaymentStatus.REFUNDED } }
                    // The lab's to-do list: paid tests still waiting for a report.
                    : query.status === "AWAITING_REPORT"
                        ? { diagnosticPayment: { status: PaymentStatus.PAID }, tests: { some: { status: { not: "REPORT_READY" } } } }
                        : {};

    const prescriptions = await prisma.prescription.findMany({
        where: {
            tests: { some: {} },
            ...statusFilter,
            ...(searchTerm
                ? {
                    OR: [
                        { patient: { name: { contains: searchTerm, mode: "insensitive" } } },
                        { patient: { email: { contains: searchTerm, mode: "insensitive" } } },
                        { doctor: { name: { contains: searchTerm, mode: "insensitive" } } },
                        { tests: { some: { name: { contains: searchTerm, mode: "insensitive" } } } },
                    ],
                }
                : {}),
        },
        orderBy: { createdAt: "desc" },
        take: 200,
        include: { ...orderInclude, patient: { select: { name: true, email: true, contactNumber: true } } },
    });

    const orders = prescriptions.map((p) => ({ ...toOrder(p), patient: p.patient }));
    const sum = (list: typeof orders) => Math.round(list.reduce((total, o) => total + o.total, 0) * 100) / 100;
    const paid = orders.filter((o) => o.status === PaymentStatus.PAID);
    const unpaid = orders.filter((o) => o.status === PaymentStatus.UNPAID);

    return {
        orders,
        summary: {
            paid: { count: paid.length, amount: Math.round(paid.reduce((t, o) => t + (o.payment?.amount ?? o.total), 0) * 100) / 100 },
            unpaid: { count: unpaid.length, amount: sum(unpaid) },
        },
    };
};

export const DiagnosticService = {
    getTests,
    createTest,
    updateTest,
    deleteTest,
    resolvePrescribedTests,
    prescribedTestRows,
    diffTestRows,
    syncTestPayment,
    expireCheckout,
    sameTests,
    getMyTests,
    createCheckout,
    fulfillCheckout,
    verifySession,
    getOrders,
};
