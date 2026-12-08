import status from "http-status";
import { AppointmentStatus, PaymentStatus, Role } from "../../../generated/prisma/enums";
import AppError from "../../errorHelpers/AppError";
import { IRequestUser } from "../../interfaces/requestUser.interface";
import { prisma } from "../../lib/prisma";
import { APP_TIME_ZONE, dateKeyToDbDate, localDateKey } from "../../utils/clinicTime";

/*
 * Dashboard stats. Every query for a role runs in parallel (Promise.all) — the database is
 * remote, so sequential awaits used to add one network round-trip per count.
 */

const ACTIVE = [AppointmentStatus.SCHEDULED, AppointmentStatus.INPROGRESS];

/** Fields the dashboards need to render an appointment row. */
const appointmentRowSelect = {
    id: true,
    status: true,
    paymentStatus: true,
    tokenNumber: true,
    tokenCode: true,
    expectedTime: true,
    sessionStart: true,
    sessionEnd: true,
    createdAt: true,
    patient: { select: { id: true, name: true, profilePhoto: true } },
    doctor: { select: { id: true, name: true, designation: true, profilePhoto: true } },
} as const;

const todayDbDate = () => dateKeyToDbDate(localDateKey(new Date()));

const statusDistribution = async (where: { doctorId?: string; patientId?: string } = {}) => {
    const rows = await prisma.appointment.groupBy({ by: ["status"], _count: { id: true }, where });
    return rows.map(({ _count, status }) => ({ status, count: _count.id }));
};

/** Bookings per month for the last 12 clinic-local months, zero-filled so the chart has no gaps. */
const monthlyBookings = async (doctorId?: string) => {
    const rows: { month: string; count: number }[] = doctorId
        ? await prisma.$queryRaw`
            SELECT TO_CHAR(DATE_TRUNC('month', "createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${APP_TIME_ZONE}), 'YYYY-MM') AS month,
                   CAST(COUNT(*) AS INTEGER) AS count
            FROM "appointments"
            WHERE "doctorId" = ${doctorId} AND "createdAt" >= NOW() - INTERVAL '12 months'
            GROUP BY 1 ORDER BY 1`
        : await prisma.$queryRaw`
            SELECT TO_CHAR(DATE_TRUNC('month', "createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${APP_TIME_ZONE}), 'YYYY-MM') AS month,
                   CAST(COUNT(*) AS INTEGER) AS count
            FROM "appointments"
            WHERE "createdAt" >= NOW() - INTERVAL '12 months'
            GROUP BY 1 ORDER BY 1`;

    const counts = new Map(rows.map((r) => [r.month, Number(r.count)]));
    const [year, month] = localDateKey(new Date()).split("-").map(Number);
    return Array.from({ length: 12 }, (_, i) => {
        const d = new Date(Date.UTC(year, month - 1 - (11 - i), 1));
        const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
        return { month: key, count: counts.get(key) ?? 0 };
    });
};

const getDashboardStatsData = async (user: IRequestUser) => {
    switch (user.role) {
        case Role.SUPER_ADMIN:
        case Role.ADMIN:
            return getAdminStatsData(user.role === Role.SUPER_ADMIN);
        case Role.DOCTOR:
            return getDoctorStatsData(user);
        case Role.PATIENT:
            return getPatientStatsData(user);
        default:
            throw new AppError(status.BAD_REQUEST, "Invalid user role");
    }
};

const getAdminStatsData = async (isSuperAdmin: boolean) => {
    const today = todayDbDate();

    const [
        appointmentCount,
        doctorCount,
        patientCount,
        adminCount,
        superAdminCount,
        paymentCount,
        userCount,
        revenue,
        unpaidCount,
        todayByStatus,
        recentAppointments,
        pieChartData,
        barChartData,
    ] = await Promise.all([
        prisma.appointment.count(),
        prisma.doctor.count({ where: { isDeleted: false } }),
        prisma.patient.count({ where: { isDeleted: false } }),
        prisma.admin.count({ where: { isDeleted: false } }),
        isSuperAdmin
            ? prisma.admin.count({ where: { isDeleted: false, user: { role: Role.SUPER_ADMIN } } })
            : Promise.resolve(undefined),
        prisma.payment.count(),
        prisma.user.count(),
        prisma.payment.aggregate({ _sum: { amount: true }, where: { status: PaymentStatus.PAID } }),
        prisma.appointment.count({ where: { paymentStatus: PaymentStatus.UNPAID, status: { in: ACTIVE } } }),
        prisma.appointment.groupBy({ by: ["status"], _count: { id: true }, where: { tokenDate: today } }),
        prisma.appointment.findMany({ select: appointmentRowSelect, orderBy: { createdAt: "desc" }, take: 6 }),
        statusDistribution(),
        monthlyBookings(),
    ]);

    const todayCount = (s: AppointmentStatus) => todayByStatus.find((r) => r.status === s)?._count.id ?? 0;

    return {
        appointmentCount,
        doctorCount,
        patientCount,
        adminCount,
        superAdminCount,
        paymentCount,
        userCount,
        totalRevenue: revenue._sum.amount || 0,
        unpaidCount,
        today: {
            total: todayByStatus.reduce((sum, r) => sum + r._count.id, 0),
            scheduled: todayCount(AppointmentStatus.SCHEDULED),
            inProgress: todayCount(AppointmentStatus.INPROGRESS),
            completed: todayCount(AppointmentStatus.COMPLETED),
            canceled: todayCount(AppointmentStatus.CANCELED),
        },
        recentAppointments,
        pieChartData,
        barChartData,
    };
};

const getDoctorStatsData = async (user: IRequestUser) => {
    const doctor = await prisma.doctor.findUniqueOrThrow({
        where: { email: user.email },
        select: { id: true, averageRating: true },
    });
    const today = todayDbDate();

    const [reviewCount, patients, appointmentCount, revenue, upcomingCount, todayQueue, recentReviews, distribution, barChartData] =
        await Promise.all([
            prisma.review.count({ where: { doctorId: doctor.id } }),
            prisma.appointment.groupBy({ by: ["patientId"], where: { doctorId: doctor.id } }),
            prisma.appointment.count({ where: { doctorId: doctor.id } }),
            prisma.payment.aggregate({
                _sum: { amount: true },
                where: { status: PaymentStatus.PAID, appointment: { doctorId: doctor.id } },
            }),
            prisma.appointment.count({
                where: { doctorId: doctor.id, status: { in: ACTIVE }, expectedTime: { gte: new Date() } },
            }),
            prisma.appointment.findMany({
                where: { doctorId: doctor.id, tokenDate: today, status: { not: AppointmentStatus.CANCELED } },
                select: appointmentRowSelect,
                orderBy: [{ sessionStart: "asc" }, { tokenNumber: "asc" }],
            }),
            prisma.review.findMany({
                where: { doctorId: doctor.id },
                select: {
                    id: true,
                    rating: true,
                    comment: true,
                    createdAt: true,
                    patient: { select: { name: true, profilePhoto: true } },
                },
                orderBy: { createdAt: "desc" },
                take: 3,
            }),
            statusDistribution({ doctorId: doctor.id }),
            monthlyBookings(doctor.id),
        ]);

    return {
        reviewCount,
        averageRating: doctor.averageRating,
        patientCount: patients.length,
        appointmentCount,
        upcomingCount,
        totalRevenue: revenue._sum.amount || 0,
        todayQueue,
        recentReviews,
        appointmentStatusDistribution: distribution,
        barChartData,
    };
};

const getPatientStatsData = async (user: IRequestUser) => {
    const patient = await prisma.patient.findUniqueOrThrow({ where: { email: user.email }, select: { id: true } });

    const upcomingWhere = {
        patientId: patient.id,
        status: { in: ACTIVE },
        // include visits that started within the last hour (the patient may be in the chamber)
        expectedTime: { gte: new Date(Date.now() - 60 * 60 * 1000) },
    };

    const [appointmentCount, reviewCount, prescriptionCount, unpaidCount, upcomingCount, upcoming, recentPrescriptions, distribution, healthData] =
        await Promise.all([
            prisma.appointment.count({ where: { patientId: patient.id } }),
            prisma.review.count({ where: { patientId: patient.id } }),
            prisma.prescription.count({ where: { patientId: patient.id } }),
            prisma.appointment.count({
                where: { patientId: patient.id, paymentStatus: PaymentStatus.UNPAID, status: { in: ACTIVE } },
            }),
            prisma.appointment.count({ where: upcomingWhere }),
            prisma.appointment.findMany({
                where: upcomingWhere,
                select: appointmentRowSelect,
                orderBy: { expectedTime: "asc" },
                take: 3,
            }),
            prisma.prescription.findMany({
                where: { patientId: patient.id },
                select: {
                    id: true,
                    createdAt: true,
                    followUpDate: true,
                    pdfUrl: true,
                    doctor: { select: { name: true, designation: true } },
                },
                orderBy: { createdAt: "desc" },
                take: 3,
            }),
            statusDistribution({ patientId: patient.id }),
            prisma.patientHealthData.findUnique({ where: { patientId: patient.id }, select: { id: true } }),
        ]);

    return {
        appointmentCount,
        reviewCount,
        prescriptionCount,
        unpaidCount,
        upcomingCount,
        upcomingAppointments: upcoming,
        recentPrescriptions,
        hasHealthData: Boolean(healthData),
        appointmentStatusDistribution: distribution,
    };
};

export const StatsService = {
    getDashboardStatsData,
};
