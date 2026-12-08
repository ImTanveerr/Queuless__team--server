import { Request, Response } from "express";
import status from "http-status";
import { catchAsync } from "../../shared/catchAsync";
import { sendResponse } from "../../shared/sendResponse";
import { AvailabilityService } from "./availability.service";

const getSettings = catchAsync(async (req: Request, res: Response) => {
    const settings = await AvailabilityService.getSettings();
    sendResponse(res, {
        success: true,
        httpStatusCode: status.OK,
        message: "Clinic settings retrieved successfully",
        data: settings,
    });
});

const updateSettings = catchAsync(async (req: Request, res: Response) => {
    const result = await AvailabilityService.updateSettings(req.body);
    sendResponse(res, {
        success: true,
        httpStatusCode: status.OK,
        message: result.doctorsOutsideOfficeHours
            ? `Office hours updated. ${result.doctorsOutsideOfficeHours} doctor(s) have sessions outside the new hours; those parts can't be booked until they adjust.`
            : "Office hours updated successfully",
        data: result,
    });
});

const getMyAvailability = catchAsync(async (req: Request, res: Response) => {
    const result = await AvailabilityService.getMyAvailability(req.user);
    sendResponse(res, {
        success: true,
        httpStatusCode: status.OK,
        message: "Weekly availability retrieved successfully",
        data: result,
    });
});

const replaceMyAvailability = catchAsync(async (req: Request, res: Response) => {
    const result = await AvailabilityService.replaceMyAvailability(req.user, req.body.slots);
    sendResponse(res, {
        success: true,
        httpStatusCode: status.OK,
        message: "Weekly availability saved. It repeats every week until you change it.",
        data: result,
    });
});

const getAllDoctorsAvailability = catchAsync(async (req: Request, res: Response) => {
    const result = await AvailabilityService.getAllDoctorsAvailability();
    sendResponse(res, {
        success: true,
        httpStatusCode: status.OK,
        message: "Doctors' weekly availability retrieved successfully",
        data: result,
    });
});

const getDoctorSessions = catchAsync(async (req: Request, res: Response) => {
    const result = await AvailabilityService.getDoctorSessions(req.params.doctorId as string);
    sendResponse(res, {
        success: true,
        httpStatusCode: status.OK,
        message: "Upcoming sessions retrieved successfully",
        data: result,
    });
});

export const AvailabilityController = {
    getSettings,
    updateSettings,
    getMyAvailability,
    replaceMyAvailability,
    getAllDoctorsAvailability,
    getDoctorSessions,
};
