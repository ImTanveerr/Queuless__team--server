import { NextFunction, Request, Response } from "express";
import status from "http-status";
import multer from "multer";
import { labReportUpload } from "../config/multer.config";
import AppError from "../errorHelpers/AppError";

const MESSAGES: Partial<Record<multer.ErrorCode, string>> = {
    LIMIT_FILE_SIZE: "The report must be 10 MB or smaller.",
    LIMIT_UNEXPECTED_FILE: "The report must be a PDF, JPG, PNG or WebP file.",
    LIMIT_FILE_COUNT: "Upload one report at a time.",
};

/** Accepts one `report` file (multipart) and uploads it to Cloudinary; problems become a readable 400. */
export const uploadLabReport = (req: Request, res: Response, next: NextFunction) => {
    labReportUpload.single("report")(req, res, (error: unknown) => {
        if (error instanceof multer.MulterError) {
            return next(new AppError(status.BAD_REQUEST, MESSAGES[error.code] ?? "Couldn't read the uploaded report."));
        }
        if (error) {
            return next(new AppError(status.BAD_GATEWAY, "Couldn't upload the report right now. Please try again."));
        }
        next();
    });
};
