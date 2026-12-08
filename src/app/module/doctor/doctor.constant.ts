import { Prisma } from "../../../generated/prisma/client";

export const doctorSearchableFields = ['name', 'email', 'qualification', 'designation', 'currentWorkingPlace', 'registrationNumber', 'specialties.specialty.title'];

export const doctorFilterableFields = ['gender', 'isDeleted', 'appointmentFee', 'experience', 'registrationNumber', 'specialties.specialtyId', 'currentWorkingPlace', 'designation', 'qualification', 'specialties.specialty.title', 'user.role'];

export const doctorIncludeConfig : Partial<Record<keyof Prisma.DoctorInclude, Prisma.DoctorInclude[keyof Prisma.DoctorInclude]>> ={
    user: true,
    specialties: {
        include:{
            specialty: true
        }
    },
    appointments: {
        include: {
            patient: true,
            doctor: true,

        }
    },
    availabilities: true,
    prescriptions: true,
    reviews: true,
}

/**
 * What anonymous / non-admin callers of the public doctor list may `include`: nothing that exposes
 * patients (appointments, prescriptions) or account details (user).
 */
export const publicDoctorIncludeConfig : Partial<Record<keyof Prisma.DoctorInclude, Prisma.DoctorInclude[keyof Prisma.DoctorInclude]>> = {
    specialties: doctorIncludeConfig.specialties,
    availabilities: { select: { id: true, dayOfWeek: true, startTime: true, endTime: true } },
    reviews: { select: { id: true, rating: true, comment: true, createdAt: true } },
}