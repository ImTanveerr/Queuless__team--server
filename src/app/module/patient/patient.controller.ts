import { Request, Response } from "express";
import status from "http-status";
import { IQueryParams } from "../../interfaces/query.interface";
import { IRequestUser } from "../../interfaces/requestUser.interface";
import { catchAsync } from "../../shared/catchAsync";
import { sendResponse } from "../../shared/sendResponse";
import { PatientService } from "./patient.service";


const updateMyProfile = catchAsync(async (req : Request, res : Response) =>{

    const user = req.user as IRequestUser;
    const payload = req.body;
 

    const result = await PatientService.updateMyProfile(user, payload);

    sendResponse(res, {
        success: true,
        httpStatusCode : status.OK,
        message : "Profile updated successfully",
        data : result
    });
})

const getAllPatients = catchAsync(async (req : Request, res : Response) => {
    const result = await PatientService.getAllPatients(req.query as IQueryParams);
    sendResponse(res, {
        success: true,
        httpStatusCode : status.OK,
        message : "Patients retrieved successfully",
        data : result.data,
        meta : result.meta,
    });
})

const getPatientById = catchAsync(async (req : Request, res : Response) => {
    const result = await PatientService.getPatientById(req.params.id as string);
    sendResponse(res, {
        success: true,
        httpStatusCode : status.OK,
        message : "Patient retrieved successfully",
        data : result,
    });
})

const updatePatient = catchAsync(async (req : Request, res : Response) => {
    const result = await PatientService.updatePatient(req.params.id as string, req.body);
    sendResponse(res, {
        success: true,
        httpStatusCode : status.OK,
        message : "Patient updated successfully",
        data : result,
    });
})

const deletePatient = catchAsync(async (req : Request, res : Response) => {
    const result = await PatientService.deletePatient(req.params.id as string);
    sendResponse(res, {
        success: true,
        httpStatusCode : status.OK,
        message : result.cancelledAppointments
            ? `Patient deleted. ${result.cancelledAppointments} upcoming appointment(s) were cancelled.`
            : "Patient deleted successfully",
        data : result,
    });
})

const getMedicalReportViewUrl = catchAsync(async (req : Request, res : Response) => {
    const result = await PatientService.getMedicalReportViewUrl(req.user as IRequestUser, req.params.reportId as string);
    sendResponse(res, {
        success: true,
        httpStatusCode : status.OK,
        message : "Report link created",
        data : result,
    });
})

export const PatientController = {
    getMedicalReportViewUrl,
    updateMyProfile,
    getAllPatients,
    getPatientById,
    updatePatient,
    deletePatient,
}