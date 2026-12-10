/* eslint-disable @typescript-eslint/no-explicit-any */
import { deleteFileFromCloudinary } from "../../config/cloudinary.config";
import { IRequestUser } from "../../interfaces/requestUser.interface";
import status from "http-status";
import { Role, Specialty } from "../../../generated/prisma/client";
import AppError from "../../errorHelpers/AppError";
import { auth } from "../../lib/auth";
import { prisma } from "../../lib/prisma";
import { staffInvites } from "../../utils/staffInvite";
import { ICreateAdminPayload, ICreateDoctorPayload } from "./user.interface";

/**
 * Emails a newly created doctor/admin their sign-in email, temporary password and a verification
 * code. Never throws: the account already exists, so a mail problem is reported, not fatal.
 */
const sendStaffWelcome = async (email: string, name: string, role: Role, temporaryPassword: string) => {
    staffInvites.ready(email, { name, role, temporaryPassword });
    try {
        await auth.api.sendVerificationOTP({ body: { email, type: "email-verification" } });
        return true;
    } catch (error) {
        console.error(`Failed to send the welcome email to ${email}:`, error);
        return false;
    } finally {
        staffInvites.clear(email);
    }
};

const createDoctor = async (payload: ICreateDoctorPayload) => {

    const specialties: Specialty[] = [];

    for (const specialtyId of payload.specialties) {
        const specialty = await prisma.specialty.findUnique({
            where: {
                id: specialtyId
            }
        })
        if (!specialty) {
            // throw new Error(`Specialty with id ${specialtyId} not found`);
            throw new AppError(status.NOT_FOUND, `Specialty with id ${specialtyId} not found`);
        }
        specialties.push(specialty);
    }


    const userExists = await prisma.user.findUnique({
        where: {
            email: payload.doctor.email
        }
    })

    if (userExists) {
        // throw new Error("User with this email already exists");
        throw new AppError(status.CONFLICT, "User with this email already exists");
    }

    staffInvites.begin(payload.doctor.email);
    const userData = await auth.api.signUpEmail({
        body: {
            email: payload.doctor.email,
            password: payload.password,
            role: Role.DOCTOR,
            name: payload.doctor.name,
            needPasswordChange: true,
        }
    }).catch((error) => {
        staffInvites.clear(payload.doctor.email);
        throw error;
    })


    try {
        const result = await prisma.$transaction(async (tx) => {
            const doctorData = await tx.doctor.create({
                data: {
                    userId: userData.user.id,
                    ...payload.doctor,
                }
            })

            const doctorSpecialtyData = specialties.map((specialty) => {
                return {
                    doctorId: doctorData.id,
                    specialtyId: specialty.id,
                }
            })

            await tx.doctorSpecialty.createMany({
                data: doctorSpecialtyData
            })

            const doctor = await tx.doctor.findUnique({
                where: {
                    id: doctorData.id
                },
                select: {
                    id: true,
                    userId: true,
                    name: true,
                    email: true,
                    profilePhoto: true,
                    contactNumber: true,
                    address: true,
                    registrationNumber: true,
                    experience: true,
                    gender: true,
                    appointmentFee: true,
                    qualification: true,
                    currentWorkingPlace: true,
                    designation: true,
                    createdAt: true,
                    updatedAt: true,
                    user: {
                        select: {
                            id: true,
                            email: true,
                            name: true,
                            role: true,
                            status: true,
                            emailVerified: true,
                            image: true,
                            isDeleted: true,
                            deletedAt: true,
                            createdAt: true,
                            updatedAt: true,
                        }
                    },
                    specialties: {
                        select: {
                            specialty: {
                                select: {
                                    title: true,
                                    id: true
                                }
                            }
                        }
                    }
                }
            })

            return doctor;

        })

        const welcomeEmailSent = await sendStaffWelcome(payload.doctor.email, payload.doctor.name, Role.DOCTOR, payload.password);
        return { ...result, welcomeEmailSent };
    } catch (error) {
        staffInvites.clear(payload.doctor.email);
        console.log("Transaction error : ", error);
        await prisma.user.delete({
            where: {
                id: userData.user.id
            }
        })
        throw error;
    }
}

const createAdmin = async (payload: ICreateAdminPayload, requester: IRequestUser) => {
    // Admins may add admins; only a super admin may create another super admin.
    if (payload.role === Role.SUPER_ADMIN && requester.role !== Role.SUPER_ADMIN) {
        throw new AppError(status.FORBIDDEN, "Only a super admin can create a super admin account.");
    }

    const userExists = await prisma.user.findUnique({
        where: {
            email: payload.admin.email
        }
    })

    if (userExists) {
        throw new AppError(status.CONFLICT, "User with this email already exists");
    }

    const { admin, role, password } = payload;



    staffInvites.begin(admin.email);
    const userData = await auth.api.signUpEmail({
        body: {
            ...admin,
            password,
            role,
            needPasswordChange: true,
        }
    }).catch((error) => {
        staffInvites.clear(admin.email);
        throw error;
    })

    try {
        const adminData = await prisma.admin.create({
            data: {
                userId: userData.user.id,
                ...admin,
            }
        })

        const welcomeEmailSent = await sendStaffWelcome(admin.email, admin.name, role, password);
        return { ...adminData, welcomeEmailSent };
    } catch (error: any) {
        staffInvites.clear(admin.email);
        console.log("Error creating admin: ", error);
        await prisma.user.delete({
            where: {
                id: userData.user.id
            }
        })
        throw error;
    }


}


export interface IUpdateMyProfilePayload {
    name?: string;
    contactNumber?: string;
    address?: string;
    removePhoto?: boolean;
}

const isCloudinaryUrl = (url?: string | null) => !!url && url.includes("res.cloudinary.com");

/**
 * Lets any signed-in user edit their own profile: name, contact number, address (patients and
 * doctors) and profile photo. Professional/medical details stay managed elsewhere.
 * `uploadedPhotoUrl` is the Cloudinary URL of a newly uploaded photo, if any.
 */
const updateMyProfile = async (user: IRequestUser, payload: IUpdateMyProfilePayload, uploadedPhotoUrl?: string) => {
    try {
        const account = await prisma.user.findUniqueOrThrow({
            where: { id: user.userId },
            include: { patient: true, doctor: true, admin: true },
        });

        const profile = account.patient ?? account.doctor ?? account.admin;
        if (!profile) {
            throw new AppError(status.NOT_FOUND, "Profile not found for this account");
        }
        if (payload.address !== undefined && account.admin) {
            throw new AppError(status.BAD_REQUEST, "Admin profiles don't have an address");
        }

        // undefined = keep, null = remove, string = new photo
        const nextPhoto: string | null | undefined = uploadedPhotoUrl ?? (payload.removePhoto ? null : undefined);
        const previousPhoto = profile.profilePhoto;

        const profileData = {
            ...(payload.name !== undefined ? { name: payload.name } : {}),
            ...(payload.contactNumber !== undefined ? { contactNumber: payload.contactNumber || null } : {}),
            ...(payload.address !== undefined ? { address: payload.address || null } : {}),
            ...(nextPhoto !== undefined ? { profilePhoto: nextPhoto } : {}),
        };
        const accountData = {
            ...(payload.name !== undefined ? { name: payload.name } : {}),
            ...(nextPhoto !== undefined ? { image: nextPhoto } : {}),
        };

        await prisma.$transaction(async (tx) => {
            if (account.patient) await tx.patient.update({ where: { id: account.patient.id }, data: profileData });
            else if (account.doctor) await tx.doctor.update({ where: { id: account.doctor.id }, data: profileData });
            else if (account.admin) await tx.admin.update({ where: { id: account.admin.id }, data: profileData });

            if (Object.keys(accountData).length) {
                await tx.user.update({ where: { id: account.id }, data: accountData });
            }
        });

        // Replaced or removed: clean up the old Cloudinary image (best effort).
        if (nextPhoto !== undefined && previousPhoto && previousPhoto !== nextPhoto && isCloudinaryUrl(previousPhoto)) {
            await deleteFileFromCloudinary(previousPhoto).catch((error) =>
                console.error("Failed to delete old profile photo:", error),
            );
        }

        const updated = await prisma.user.findUniqueOrThrow({
            where: { id: account.id },
            select: {
                id: true, name: true, email: true, role: true, image: true,
                patient: { select: { name: true, contactNumber: true, address: true, profilePhoto: true } },
                doctor: { select: { name: true, contactNumber: true, address: true, profilePhoto: true } },
                admin: { select: { name: true, contactNumber: true, profilePhoto: true } },
            },
        });
        return updated;
    } catch (error) {
        // Don't leave an orphaned upload behind if the update failed.
        if (uploadedPhotoUrl) {
            await deleteFileFromCloudinary(uploadedPhotoUrl).catch(() => undefined);
        }
        throw error;
    }
}

export const UserService = {
    updateMyProfile,
    createDoctor,
    createAdmin,
}