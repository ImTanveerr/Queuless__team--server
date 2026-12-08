import status from "http-status";
import { Patient, Prisma } from "../../../generated/prisma/client";
import { AppointmentStatus, Role, UserStatus } from "../../../generated/prisma/enums";
import { deleteFileFromCloudinary, getSignedPdfViewUrl, parseCloudinaryUrl } from "../../config/cloudinary.config";
import AppError from "../../errorHelpers/AppError";
import { IQueryParams } from "../../interfaces/query.interface";
import { IRequestUser } from "../../interfaces/requestUser.interface";
import { prisma } from "../../lib/prisma";
import { QueryBuilder } from "../../utils/QueryBuilder";
import { patientFilterableFields, patientSearchableFields } from "./patient.constant";
import { IAdminUpdatePatientPayload, IUpdatePatientHealthDataPayload, IUpdatePatientProfilePayload } from "./patient.interface";
import { convertToDateTime } from "./patient.utils";

const updateMyProfile = async (user : IRequestUser , payload : IUpdatePatientProfilePayload) => {
    // throw new Error("This is an intentional error to test Sentry integration in the backend.");
    const patientData = await prisma.patient.findUniqueOrThrow({
        where : {
            email : user.email
        },
        include:{
            patientHealthData : true,
            medicalReports : true,
        }
    });

    await prisma.$transaction(async (tx) => {
        if(payload.patientInfo){
            await tx.patient.update({
                where : {
                    id : patientData.id
                },
                data : {
                    ...payload.patientInfo
                }
            });

            if(payload.patientInfo.name || payload.patientInfo.profilePhoto){
                const userData = {
                    name : payload.patientInfo.name ? payload.patientInfo.name : patientData.name,
                    image : payload.patientInfo.profilePhoto ? payload.patientInfo.profilePhoto : patientData.profilePhoto,
                }
                await tx.user.update({
                    where: {
                        id: patientData.userId
                    },
                    data: {
                        ...userData
                    }
                });
            };

            
        }

        if (payload.patientHealthData) {
            const healthDataToSave: IUpdatePatientHealthDataPayload = {
                ...payload.patientHealthData,
            };

            if (payload.patientHealthData.dateOfBirth) {
                const dateOfBirth = convertToDateTime(
                    typeof healthDataToSave.dateOfBirth === "string" ? healthDataToSave.dateOfBirth : undefined
                );
                if (!dateOfBirth || dateOfBirth > new Date()) {
                    throw new AppError(status.BAD_REQUEST, "Enter a valid date of birth (not in the future).");
                }
                healthDataToSave.dateOfBirth = dateOfBirth;
            }

            // The first save creates the record, which needs these fields.
            if (!patientData.patientHealthData) {
                const required = ["gender", "dateOfBirth", "bloodGroup", "height", "weight"] as const;
                const missing = required.filter((field) => {
                    const value = healthDataToSave[field];
                    return value === undefined || value === null || (typeof value === "string" && !value.trim());
                });
                if (missing.length) {
                    throw new AppError(status.BAD_REQUEST, `Please fill in: ${missing.join(", ")}.`);
                }
            }

            await tx.patientHealthData.upsert({
                where: {
                    patientId: patientData.id
                },
                update: healthDataToSave,
                create: {
                    patientId: patientData.id,
                    ...healthDataToSave
                }
            })
        }

        if(payload.medicalReports && Array.isArray(payload.medicalReports) && payload.medicalReports.length > 0){
            for (const report of payload.medicalReports){
                if(report.shouldDelete && report.reportId){
                    const deletedReport = await tx.medicalReport.delete({
                        where : {
                            id : report.reportId,
                        }
                    });

                    if(deletedReport.reportLink){
                        await deleteFileFromCloudinary(deletedReport.reportLink);
                    }
                }else if(report.reportName && report.reportLink){
                    await tx.medicalReport.create({
                        data : {
                            patientId : patientData.id,
                            reportName : report.reportName,
                            reportLink : report.reportLink,
                        }
                    });
                }
            }
        }
    });

    const result = await prisma.patient.findUnique({
        where: {
            id: patientData.id
        },
        include: {
            user: true,
            patientHealthData: true,
            medicalReports: true,
        }
    });

    return result;
};

// ---------------------------------------------------------------- admin: monitor & manage patients

/** GET /patients — paginated, searchable list for admins. Deleted patients are hidden. */
const getAllPatients = async (query: IQueryParams) => {
    const queryBuilder = new QueryBuilder<Patient, Prisma.PatientWhereInput, Prisma.PatientInclude>(
        prisma.patient,
        query,
        {
            searchableFields: patientSearchableFields,
            filterableFields: patientFilterableFields,
        }
    );

    return queryBuilder
        .search()
        .filter()
        .where({ isDeleted: false })
        .include({
            user: { select: { id: true, status: true, emailVerified: true, createdAt: true } },
            patientHealthData: { select: { gender: true, bloodGroup: true, dateOfBirth: true } },
            _count: { select: { appointments: true, prescriptions: true, medicalReports: true } },
        })
        .paginate()
        .sort()
        .execute();
};

/** GET /patients/:id — full picture of one patient for admins. */
const getPatientById = async (id: string) => {
    const patient = await prisma.patient.findFirst({
        where: { id, isDeleted: false },
        include: {
            user: {
                select: { id: true, status: true, emailVerified: true, needPasswordChange: true, createdAt: true },
            },
            patientHealthData: true,
            medicalReports: { orderBy: { createdAt: "desc" } },
            appointments: {
                include: {
                    doctor: { select: { id: true, name: true, email: true, designation: true } },
                    payment: { select: { id: true, amount: true, status: true, invoiceUrl: true } },
                    prescription: { select: { id: true, pdfUrl: true } },
                },
                orderBy: { sessionStart: "desc" },
                take: 20,
            },
            _count: { select: { appointments: true, prescriptions: true, medicalReports: true, reviews: true } },
        },
    });

    if (!patient) {
        throw new AppError(status.NOT_FOUND, "Patient not found");
    }

    // Visit summary across all appointments, not just the 20 most recent above.
    const [byStatus, paid] = await Promise.all([
        prisma.appointment.groupBy({ by: ["status"], where: { patientId: id }, _count: { _all: true } }),
        prisma.payment.aggregate({ where: { appointment: { patientId: id }, status: "PAID" }, _sum: { amount: true } }),
    ]);

    return {
        ...patient,
        appointmentSummary: {
            ...Object.fromEntries(Object.values(AppointmentStatus).map((s) => [s, 0])),
            ...Object.fromEntries(byStatus.map((row) => [row.status, row._count._all])),
            totalPaid: paid._sum.amount ?? 0,
        },
    };
};

/** PATCH /patients/:id — admins may correct contact details; the login name stays in sync. */
const updatePatient = async (id: string, payload: IAdminUpdatePatientPayload) => {
    const patient = await prisma.patient.findFirst({ where: { id, isDeleted: false } });
    if (!patient) {
        throw new AppError(status.NOT_FOUND, "Patient not found");
    }

    const data = {
        ...(payload.name !== undefined ? { name: payload.name } : {}),
        ...(payload.contactNumber !== undefined ? { contactNumber: payload.contactNumber || null } : {}),
        ...(payload.address !== undefined ? { address: payload.address || null } : {}),
    };

    if (Object.keys(data).length === 0) {
        throw new AppError(status.BAD_REQUEST, "Nothing to update");
    }

    await prisma.$transaction(async (tx) => {
        await tx.patient.update({ where: { id }, data });
        if (data.name) {
            await tx.user.update({ where: { id: patient.userId }, data: { name: data.name } });
        }
    });

    return getPatientById(id);
};

/**
 * DELETE /patients/:id — soft delete. The account can no longer sign in, active sessions end,
 * and upcoming visits are cancelled so their serials go back to other patients.
 * Medical history (appointments, prescriptions, reports) is kept.
 */
const deletePatient = async (id: string) => {
    const patient = await prisma.patient.findFirst({ where: { id, isDeleted: false } });
    if (!patient) {
        throw new AppError(status.NOT_FOUND, "Patient not found");
    }

    const now = new Date();

    const cancelled = await prisma.$transaction(async (tx) => {
        await tx.patient.update({ where: { id }, data: { isDeleted: true, deletedAt: now } });
        await tx.user.update({
            where: { id: patient.userId },
            data: { isDeleted: true, deletedAt: now, status: UserStatus.DELETED },
        });
        await tx.session.deleteMany({ where: { userId: patient.userId } });

        const upcoming = await tx.appointment.updateMany({
            where: { patientId: id, status: AppointmentStatus.SCHEDULED, expectedTime: { gt: now } },
            data: { status: AppointmentStatus.CANCELED, tokenNumber: null },
        });
        return upcoming.count;
    });

    return { message: "Patient deleted successfully", cancelledAppointments: cancelled };
};

/**
 * GET /patients/reports/:reportId/view — a link that opens a medical report in the browser.
 * Cloudinary refuses plain links to PDFs on this account, so PDFs get a short-lived signed link;
 * images are served from their stored link. Allowed: the patient, admins, and doctors who have had
 * an appointment with the patient. Anyone else gets "not found".
 */
const getMedicalReportViewUrl = async (user: IRequestUser, reportId: string) => {
    const report = await prisma.medicalReport.findUnique({
        where: { id: reportId },
        include: { patient: { select: { id: true, email: true } } },
    });

    let allowed = false;
    if (report) {
        if (user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN) {
            allowed = true;
        } else if (user.role === Role.PATIENT) {
            allowed = report.patient.email === user.email;
        } else if (user.role === Role.DOCTOR) {
            allowed = (await prisma.appointment.count({
                where: { patientId: report.patient.id, doctor: { email: user.email } },
            })) > 0;
        }
    }
    if (!report || !allowed) {
        throw new AppError(status.NOT_FOUND, "Report not found");
    }

    const parsed = parseCloudinaryUrl(report.reportLink);
    const isPdf = parsed?.resourceType === "raw" || parsed?.format.toLowerCase() === "pdf" || /\.pdf($|\?)/i.test(report.reportLink);
    const url = isPdf ? getSignedPdfViewUrl(report.reportLink) : report.reportLink;
    if (!url) {
        throw new AppError(status.NOT_FOUND, "This report's file can't be opened");
    }
    return { url };
};

export const PatientService = {
    getMedicalReportViewUrl,
    updateMyProfile,
    getAllPatients,
    getPatientById,
    updatePatient,
    deletePatient,
}