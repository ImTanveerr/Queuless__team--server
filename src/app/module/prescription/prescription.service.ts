import status from "http-status";
import { Role } from "../../../generated/prisma/enums";
import { deleteFileFromCloudinary, getSignedPdfViewUrl, parseCloudinaryUrl, uploadPdfToCloudinary } from "../../config/cloudinary.config";
import { envVars } from "../../config/env";
import AppError from "../../errorHelpers/AppError";
import { IRequestUser } from "../../interfaces/requestUser.interface";
import { prisma } from "../../lib/prisma";
import { formatLocalDateTime } from "../../utils/clinicTime";
import { sendEmail } from "../../utils/email";
import { fmtDate } from "../../utils/pdfDocument";
import { onPrescriptionIssued } from "../notification/notification.events";
import { ICreatePrescriptionPayload } from "./prescription.interface";
import { IPrescriptionMedicineInput, IUpdatePrescriptionPayload } from "./prescription.interface";
import { DiagnosticService } from "../diagnostic/diagnostic.service";
import { buildPrescriptionPdf, PRESCRIPTION_DESIGN, prescriptionSummaryText } from "./prescription.utils";

const medicineRow = (medicine: IPrescriptionMedicineInput, index: number) => ({
    name: medicine.name,
    dosage: medicine.dosage ?? null,
    morning: medicine.morning,
    noon: medicine.noon,
    night: medicine.night,
    mealTiming: medicine.mealTiming,
    duration: medicine.duration ?? null,
    notes: medicine.notes ?? null,
    sortOrder: index,
});

/** Medicines and tests in the order the doctor wrote them. */
const prescriptionItems = {
    medicines: { orderBy: { sortOrder: "asc" as const } },
    tests: { orderBy: { sortOrder: "asc" as const } },
};

const givePrescription = async (user : IRequestUser, payload : ICreatePrescriptionPayload) => {
    const doctorData = await prisma.doctor.findUniqueOrThrow({
        where: {
            email: user?.email
        },
    });

    const appointmentData = await prisma.appointment.findUniqueOrThrow({
        where: {
            id: payload.appointmentId
        },
        include: {
            patient: true,
            doctor: {
                include: {
                    specialties: { include: { specialty: { select: { title: true } } } },
                },
            },
        }
    });

    if(appointmentData.doctorId !== doctorData.id){
        throw new AppError(status.BAD_REQUEST, "You can only give prescription for your own appointments");
    }

    const isAlreadyPrescribed = await prisma.prescription.findFirst({
        where: {
            appointmentId : payload.appointmentId
        }
    });

    if (isAlreadyPrescribed) {
        throw new AppError(status.BAD_REQUEST, "You have already given prescription for this appointment. You can update the prescription instead.");
    }

    const followUpDate = new Date(payload.followUpDate);

    // Tests come from the catalog: copy in each test's name and current price.
    const tests = await DiagnosticService.resolvePrescribedTests(payload.tests);
   

   const result = await prisma.$transaction(async (tx) => {
       const result = await tx.prescription.create({
           data: {
               appointmentId: payload.appointmentId,
               instructions: payload.instructions ?? null,
               followUpDate,
               doctorId: appointmentData.doctorId,
               patientId: appointmentData.patientId,
               medicines: { create: payload.medicines.map(medicineRow) },
               tests: { create: DiagnosticService.prescribedTestRows(tests) },
           }
       });

       // The patient pays for the tests from their Diagnostic tests page.
       await DiagnosticService.syncTestPayment(tx, result.id);

       const pdfBuffer = await buildPrescriptionPdf(result.id, { db: tx });

       const fileName = `Prescription-${result.id}.pdf`;
       const uploadedFile = await uploadPdfToCloudinary(pdfBuffer, "prescriptions", `prescription-${PRESCRIPTION_DESIGN}-${result.id}`);
       const pdfUrl = uploadedFile.secure_url;

       const updatedPrescription = await tx.prescription.update({
           where: {
               id: result.id
           },
           data: {
               pdfUrl
           }
       });

       return { updatedPrescription, pdfBuffer, fileName };
   }, {
    maxWait : 15000,
    timeout: 20000,
   });

   // Email only after the prescription is committed, so a slow mail server can't roll it back.
   {
       const { pdfBuffer, fileName } = result;
       try {
        const patient = appointmentData.patient;
        const doctor = appointmentData.doctor;

           await sendEmail({
               to: patient.email,
               subject: `You have received a new prescription from Dr. ${doctor.name}`,
               templateName: "prescription",
               templateData: {
                    doctorName: doctor.name,
                    patientName: patient.name,
                    specialization: doctor.specialties.map((s) => s.specialty.title).join(", ") || doctor.designation,
                    appointmentDate: formatLocalDateTime(appointmentData.expectedTime),
                    issuedDate: fmtDate(new Date()),
                    prescriptionId: result.updatedPrescription.id,
                    instructions: prescriptionSummaryText({ medicines: payload.medicines, tests, advice: payload.instructions }),
                    followUpDate: fmtDate(followUpDate),
                    // Cloudinary blocks direct PDF links on this account, so link to the app's viewer.
                    pdfUrl: `${envVars.FRONTEND_URL}/api/prescriptions/${result.updatedPrescription.id}`
               },
               attachments:[
                {
                    filename: fileName,
                    content: pdfBuffer,
                    contentType: 'application/pdf'
                }
               ]
           })
       } catch (error) {
            console.log("Failed To send email notification for prescription", error);
       }
   }

    await onPrescriptionIssued(result.updatedPrescription.id, false);
    return result.updatedPrescription;
  
};

const myPrescriptions = async (user: IRequestUser) => {
    const isUserExists = await prisma.user.findUnique({
        where: {
            email: user?.email
        }
    });

    if (!isUserExists) {
        throw new AppError(status.NOT_FOUND, "User not found");
    }

    if (isUserExists.role === Role.DOCTOR) {
        const prescriptions = await prisma.prescription.findMany({
            where: {
                doctor: {
                    email: user?.email
                }
            },
            include: {
                patient: true,
                doctor: true,
                appointment: true,
                ...prescriptionItems,
            }
        });
        return prescriptions;
    }

    if (isUserExists.role === Role.PATIENT) {
        const prescriptions = await prisma.prescription.findMany({
            where: {
                patient: {
                    email: user?.email
                }
            },
            include: {
                patient: true,
                doctor: true,
                appointment: true,
                ...prescriptionItems,
            }
        });
        return prescriptions;
    }


};

const getAllPrescriptions = async () => {
    const result = await prisma.prescription.findMany({
        include: {
            patient: true,
            doctor: true,
            appointment: true,
            ...prescriptionItems,
        },
        orderBy: { createdAt: "desc" },
    })

    return result;
};

const updatePrescription = async (user: IRequestUser, prescriptionId: string, payload: IUpdatePrescriptionPayload) => {
    // Verify user exists
    const isUserExists = await prisma.user.findUnique({
        where: {
            email: user?.email
        }
    });

    if (!isUserExists) {
        throw new AppError(status.NOT_FOUND, "User not found");
    }

    // Fetch current prescription data
    const prescriptionData = await prisma.prescription.findUniqueOrThrow({
        where: {
            id: prescriptionId
        },
        include: {
            doctor: true,
            patient: true,
            appointment: true,
            tests: true,
            diagnosticPayment: { select: { status: true } },
        }
    });

    // Verify the user is the doctor for this prescription
    if (!(user?.email === prescriptionData.doctor.email)) {
        throw new AppError(status.BAD_REQUEST, "This is not your prescription!")
    }

    let testRows: ReturnType<typeof DiagnosticService.diffTestRows>["nested"] | undefined;
    let orphanedReports: string[] = [];
    if (payload.tests) {
        const keptIds = prescriptionData.tests.map((t) => t.diagnosticTestId).filter((id): id is string => !!id);
        const tests = await DiagnosticService.resolvePrescribedTests(payload.tests, keptIds);

        if (prescriptionData.diagnosticPayment && prescriptionData.diagnosticPayment.status !== "UNPAID") {
            // Paid tests can't be swapped, and keep the price the patient paid (notes may still change).
            if (!DiagnosticService.sameTests(prescriptionData.tests, tests)) {
                throw new AppError(status.BAD_REQUEST, "The patient has already paid for these tests, so the test list can't be changed. You can still edit the notes.");
            }
            const paidPrice = new Map(prescriptionData.tests.map((t) => [t.diagnosticTestId, t.price]));
            for (const test of tests) test.price = paidPrice.get(test.diagnosticTestId) ?? test.price;
        }
        // Tests that stay are updated in place, keeping their lab progress and report.
        ({ nested: testRows, orphanedReports } = DiagnosticService.diffTestRows(DiagnosticService.prescribedTestRows(tests), prescriptionData.tests));
    }

    const followUpDate = payload.followUpDate ? new Date(payload.followUpDate) : prescriptionData.followUpDate;

    // Save the changes, rebuild the PDF from what was saved, and store it, all or nothing.
    const { result, pdfBuffer, staleCheckout } = await prisma.$transaction(async (tx) => {
        await tx.prescription.update({
            where: { id: prescriptionId },
            data: {
                followUpDate,
                ...(payload.instructions !== undefined ? { instructions: payload.instructions } : {}),
                ...(payload.medicines ? { medicines: { deleteMany: {}, create: payload.medicines.map(medicineRow) } } : {}),
                ...(testRows ? { tests: testRows } : {}),
            },
        });

        // Unpaid test totals follow the new list (a paid payment is never changed).
        const staleCheckout = testRows ? await DiagnosticService.syncTestPayment(tx, prescriptionId) : null;

        const remaining = await tx.prescription.findUniqueOrThrow({
            where: { id: prescriptionId },
            select: { instructions: true, _count: { select: { medicines: true, tests: true } } },
        });
        if (!remaining.instructions && remaining._count.medicines === 0 && remaining._count.tests === 0) {
            throw new AppError(status.BAD_REQUEST, "Add at least one medicine, test or advice");
        }

        const pdfBuffer = await buildPrescriptionPdf(prescriptionId, { db: tx, revisedAt: new Date() });
        const uploadedFile = await uploadPdfToCloudinary(pdfBuffer, "prescriptions", `prescription-${PRESCRIPTION_DESIGN}-${prescriptionId}`);

        const result = await tx.prescription.update({
            where: { id: prescriptionId },
            data: { pdfUrl: uploadedFile.secure_url },
            include: {
                patient: true,
                doctor: true,
                appointment: true,
                medicines: { orderBy: { sortOrder: "asc" } },
                tests: { orderBy: { sortOrder: "asc" } },
            },
        });
        return { result, pdfBuffer, staleCheckout };
    }, { maxWait: 15000, timeout: 20000 });

    // The total changed while the patient had a checkout open: close it so they pay the new amount.
    await DiagnosticService.expireCheckout(staleCheckout);

    // Reports of tests the doctor removed.
    for (const reportUrl of orphanedReports) {
        await deleteFileFromCloudinary(reportUrl).catch(() => undefined);
    }

    // The old PDF is no longer referenced.
    if (prescriptionData.pdfUrl && prescriptionData.pdfUrl !== result.pdfUrl) {
        await deleteFileFromCloudinary(prescriptionData.pdfUrl).catch((deleteError) =>
            console.error("Failed to delete old PDF from Cloudinary:", deleteError));
    }

    // Step 5: Send updated prescription email to patient
    try {
        await sendEmail({
            to: result.patient.email,
            subject: `Your Prescription has been Updated by ${result.doctor.name}`,
            templateName: "prescription",
            templateData: {
                patientName: result.patient.name,
                doctorName: result.doctor.name,
                specialization: result.doctor.designation,
                prescriptionId: result.id,
                appointmentDate: formatLocalDateTime(result.appointment.expectedTime),
                issuedDate: fmtDate(result.createdAt),
                followUpDate: fmtDate(result.followUpDate),
                instructions: prescriptionSummaryText({ medicines: result.medicines, tests: result.tests, advice: result.instructions }),
                pdfUrl: `${envVars.FRONTEND_URL}/api/prescriptions/${result.id}`
            },
            attachments: [
                {
                    filename: `Prescription-${result.id}.pdf`,
                    content: pdfBuffer,
                    contentType: "application/pdf"
                }
            ]
        });
    } catch (emailError) {
        // Log email error but don't fail the prescription update
        console.error("Failed to send updated prescription email:", emailError);
    }

    await onPrescriptionIssued(result.id, true);
    return result;
};

const deletePrescription = async (user: IRequestUser, prescriptionId: string): Promise<void> => {
    // Verify user exists
    const isUserExists = await prisma.user.findUnique({
        where: {
            email: user?.email
        }
    });

    if (!isUserExists) {
        throw new AppError(status.NOT_FOUND, "User not found");
    }

    // Fetch prescription data
    const prescriptionData = await prisma.prescription.findUniqueOrThrow({
        where: {
            id: prescriptionId
        },
        include: {
            doctor: true
        }
    });

    // Verify the user is the doctor for this prescription
    if (!(user?.email === prescriptionData.doctor.email)) {
        throw new AppError(status.BAD_REQUEST, "This is not your prescription!")
    }

    // Delete PDF from Cloudinary if it exists
    if (prescriptionData.pdfUrl) {
        try {
            await deleteFileFromCloudinary(prescriptionData.pdfUrl);
        } catch (deleteError) {
            // Log but don't fail - still delete from database
            console.error("Failed to delete PDF from Cloudinary:", deleteError);
        }
    }

    // Delete prescription from database
    await prisma.prescription.delete({
        where: {
            id: prescriptionId
        }
    });
}


/**
 * A short-lived link that opens the prescription PDF (stored on Cloudinary) in the browser.
 * Allowed: the patient it was written for, the doctor who wrote it, and admins.
 */
const getPrescriptionViewUrl = async (user: IRequestUser, prescriptionId: string) => {
    const prescription = await prisma.prescription.findUnique({
        where: { id: prescriptionId },
        include: { patient: { select: { email: true } }, doctor: { select: { email: true } } },
    });

    const isAdmin = user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN;
    const isOwner = prescription && (prescription.patient.email === user.email || prescription.doctor.email === user.email);
    if (!prescription || (!isAdmin && !isOwner)) {
        throw new AppError(status.NOT_FOUND, "Prescription not found");
    }

    // Rebuild PDFs made with an older design (or missing) before showing them.
    let pdfUrl = prescription.pdfUrl;
    if (!pdfUrl || !parseCloudinaryUrl(pdfUrl) || !pdfUrl.includes(`/prescription-${PRESCRIPTION_DESIGN}-`)) {
        const pdf = await buildPrescriptionPdf(prescription.id);
        const uploaded = await uploadPdfToCloudinary(pdf, "prescriptions", `prescription-${PRESCRIPTION_DESIGN}-${prescription.id}`);
        await prisma.prescription.update({ where: { id: prescription.id }, data: { pdfUrl: uploaded.secure_url } });
        if (pdfUrl && parseCloudinaryUrl(pdfUrl)) await deleteFileFromCloudinary(pdfUrl).catch(() => undefined);
        pdfUrl = uploaded.secure_url;
    }

    const url = getSignedPdfViewUrl(pdfUrl);
    if (!url) {
        throw new AppError(status.NOT_FOUND, "This prescription has no PDF");
    }
    return { url };
};

export const PrescriptionService = {
    getPrescriptionViewUrl,
    givePrescription,
    myPrescriptions,
    getAllPrescriptions,
    updatePrescription,
    deletePrescription
}