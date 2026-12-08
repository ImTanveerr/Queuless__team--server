import status from "http-status";
import { Doctor, Prisma } from "../../../generated/prisma/client";
import { UserStatus } from "../../../generated/prisma/enums";
import AppError from "../../errorHelpers/AppError";
import { IQueryParams } from "../../interfaces/query.interface";
import { prisma } from "../../lib/prisma";
import { QueryBuilder } from "../../utils/QueryBuilder";
import { AvailabilityService } from "../availability/availability.service";
import { doctorFilterableFields, doctorIncludeConfig, doctorSearchableFields, publicDoctorIncludeConfig } from "./doctor.constant";
import { IUpdateDoctorPayload } from "./doctor.interface";

// /doctors?specialty=cardiology&include=availabilities,appointments
/** `isAdmin`: admins get full records; everyone else only public-safe fields and includes. */
const getAllDoctors = async (query : IQueryParams, isAdmin = false) => {
    // const doctors = await prisma.doctor.findMany({
    //     where: {
    //         isDeleted: false,
    //     },
    //     include: {
    //         user: true,
    //         specialties: {
    //             include: {
    //                 specialty: true
    //             }
    //         }
    //     }
    // })

    // // const query = new QueryBuilder().paginate().search().filter();
    // return doctors;

    const queryBuilder = new QueryBuilder<Doctor, Prisma.DoctorWhereInput, Prisma.DoctorInclude>(
        prisma.doctor,
        query,
        {
            searchableFields: doctorSearchableFields,
            filterableFields: doctorFilterableFields,
        }
    )

    const result = await queryBuilder
        .search()
        .filter()
        .where({
            isDeleted: false,
        })
        .include({
            // Admins see the whole account; the public only whether it's active.
            user: isAdmin ? true : { select: { status: true } },
            specialties: {
                include:{
                    specialty: true
                }
            },
        })
        .dynamicInclude(isAdmin ? doctorIncludeConfig : publicDoctorIncludeConfig)
        .paginate()
        .sort()
        .fields()
        .execute();

    if (isAdmin) return result;

    // Public callers don't get the doctor's personal contact details or internal fields
    // (same policy as GET /doctors/:id/public).
    const PRIVATE_FIELDS = ["email", "contactNumber", "address", "userId", "isDeleted", "deletedAt"];
    return {
        ...result,
        data: (result.data as Record<string, unknown>[]).map((doctor) =>
            Object.fromEntries(Object.entries(doctor).filter(([key]) => !PRIVATE_FIELDS.includes(key))),
        ),
    };
}

const getDoctorById = async (id: string) => {
    const doctor = await prisma.doctor.findUnique({
        where: {
            id,
            isDeleted: false,
        },
        include: {
            user: true,
            specialties: {
                include: {
                    specialty: true
                }
            },
            appointments: {
                include: {
                    patient: true,
                    prescription: true,
                },
                orderBy: { sessionStart: "desc" },
            },
            availabilities: true,
            reviews: true
        }
    })
    return doctor;
}

/**
 * Public doctor profile for the patient-facing booking pages.
 * Deliberately a whitelist: no user record, no personal contact details, no appointments
 * (those include patient records and prescriptions). Includes the doctor's weekly pattern and the
 * upcoming bookable sessions with serials left.
 */
const getPublicDoctorById = async (id: string) => {
    const doctor = await prisma.doctor.findFirst({
        where: {
            id,
            isDeleted: false,
            user: { status: UserStatus.ACTIVE },
        },
        select: {
            id: true,
            name: true,
            profilePhoto: true,
            registrationNumber: true,
            experience: true,
            gender: true,
            appointmentFee: true,
            qualification: true,
            currentWorkingPlace: true,
            designation: true,
            averageRating: true,
            specialties: {
                select: {
                    specialtyId: true,
                    specialty: { select: { id: true, title: true, icon: true } },
                },
            },
            availabilities: {
                select: { id: true, dayOfWeek: true, startTime: true, endTime: true },
            },
            reviews: {
                select: { id: true, rating: true, comment: true, createdAt: true },
                orderBy: { createdAt: "desc" },
                take: 20,
            },
        },
    });

    if (!doctor) {
        throw new AppError(status.NOT_FOUND, "Doctor not found");
    }

    const { settings, sessions } = await AvailabilityService.getDoctorSessions(doctor.id);

    return { ...doctor, settings, upcomingSessions: sessions };
}

const updateDoctor = async (id: string, payload: IUpdateDoctorPayload) => {
    const isDoctorExist = await prisma.doctor.findUnique({
        where: {
            id,
        }
    })

    if (!isDoctorExist) {
        throw new AppError(status.NOT_FOUND, "Doctor not found");
    }

    const { doctor: doctorData, specialties } = payload;

    await prisma.$transaction(async (tx) => {
        if (doctorData) {
            await tx.doctor.update({
                where: {
                    id,
                },
                data: {
                    ...doctorData,
                }
            })
        }

        if (specialties && specialties.length > 0) {
            for (const specialty of specialties) {
                const { specialtyId, shouldDelete } = specialty;
                if (shouldDelete) {
                    await tx.doctorSpecialty.delete({
                        where: {
                            doctorId_specialtyId: {
                                doctorId: id,
                                specialtyId,
                            }
                        }
                    })
                } else {
                    await tx.doctorSpecialty.upsert({
                        where: {
                            doctorId_specialtyId: {
                                doctorId: id,
                                specialtyId,
                            }
                        },
                        create: {
                            doctorId: id,
                            specialtyId,
                        },
                        update: {}
                    })
                }
            }
        }
    })

    const doctor = await getDoctorById(id);

    return doctor;
}

//soft delete
const deleteDoctor = async (id: string) => {
    const isDoctorExist = await prisma.doctor.findUnique({
        where: { id },
        include: { user: true }
    })

    if (!isDoctorExist) {
        throw new AppError(status.NOT_FOUND, "Doctor not found");
    }

    await prisma.$transaction(async (tx) => {
        await tx.doctor.update({
            where: { id },
            data: {
                isDeleted: true,
                deletedAt: new Date(),
            },
        })

        await tx.user.update({
            where: { id: isDoctorExist.userId },
            data: {
                isDeleted: true,
                deletedAt: new Date(),
                status: UserStatus.DELETED // Optional: you may also want to block the user
            },
        })

        await tx.session.deleteMany({
            where: { userId: isDoctorExist.userId }
        })

        await tx.doctorSpecialty.deleteMany({
            where: { doctorId: id }
        })
    })

    return { message: "Doctor deleted successfully" };
}

export const DoctorService = {
    getAllDoctors,
    getDoctorById,
    getPublicDoctorById,
    updateDoctor,
    deleteDoctor,
}