import { NextFunction, Request, Response } from "express";
import status from "http-status";
import multer from "multer";
import { patientFilesUpload } from "../config/multer.config";
import AppError from "../errorHelpers/AppError";

const MESSAGES: Partial<Record<multer.ErrorCode, string>> = {
    LIMIT_FILE_SIZE: "Each file must be 10 MB or smaller.",
    LIMIT_UNEXPECTED_FILE: "Medical reports must be PDF, JPG, PNG or WebP files (profile photo: JPG, PNG or WebP).",
    LIMIT_FILE_COUNT: "Upload up to 5 reports at a time.",
};

/**
 * Accepts the patient's optional `profilePhoto` and up to 5 `medicalReports` (multipart) and uploads
 * them to Cloudinary. Upload problems become a 400 with a readable message instead of a 500.
 */
export const uploadPatientFiles = (req: Request, res: Response, next: NextFunction) => {
    patientFilesUpload.fields([
        { name: "profilePhoto", maxCount: 1 },
        { name: "medicalReports", maxCount: 5 },
    ])(req, res, (error: unknown) => {
        if (error instanceof multer.MulterError) {
            return next(new AppError(status.BAD_REQUEST, MESSAGES[error.code] ?? "Couldn't read the uploaded files."));
        }
        if (error) {
            return next(new AppError(status.BAD_GATEWAY, "Couldn't upload the files right now. Please try again."));
        }
        next();
    });
};
