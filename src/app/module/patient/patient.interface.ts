import { BloodGroup, Gender } from "../../../generated/prisma/enums";


export interface IUpdatePatientInfoPayload{
    name ?: string;
    profilePhoto ?: string;
    contactNumber ?: string;
    address ?: string;
}

export interface IUpdatePatientHealthDataPayload{
    gender: Gender;
    dateOfBirth: Date;
    bloodGroup: BloodGroup;
    hasAllergies: boolean;
    hasDiabetes: boolean;
    height: string;
    weight: string;
    smokingStatus: boolean;
    dietaryPreference?: string;
    pregnancyStatus: boolean;
    mentalHealthHistory?: string;
    immunizationStatus?: string;
    hasPastSurgeries: boolean;
    recentAnxiety: boolean;
    recentDepression: boolean;
    maritalStatus?: string;
}

export interface IUpdatePatientMedicalReportPayload{
    reportName ?: string;
    reportLink ?: string;
    shouldDelete ?: boolean;
    reportId ?: string;
}

export interface IUpdatePatientProfilePayload{
    patientInfo ?: IUpdatePatientInfoPayload;
    patientHealthData ?: IUpdatePatientHealthDataPayload;
    medicalReports ?: IUpdatePatientMedicalReportPayload[];
}

/** What an admin may change on a patient's account (contact details only, never medical data). */
export interface IAdminUpdatePatientPayload {
    name ?: string;
    contactNumber ?: string | null;
    address ?: string | null;
}
