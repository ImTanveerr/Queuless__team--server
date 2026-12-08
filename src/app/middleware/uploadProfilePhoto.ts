import { NextFunction, Request, Response } from "express";
import status from "http-status";
import multer from "multer";
import { profilePhotoUpload } from "../config/multer.config";
import AppError from "../errorHelpers/AppError";

const MESSAGES: Partial<Record<multer.ErrorCode, string>> = {
    LIMIT_FILE_SIZE: "Profile photo must be 2 MB or smaller.",
    LIMIT_UNEXPECTED_FILE: "Profile photo must be a JPG, PNG or WebP image.",
    LIMIT_FILE_COUNT: "Upload one profile photo at a time.",
};

/**
 * Accepts an optional `profilePhoto` image (multipart) and uploads it to Cloudinary.
 * Turns upload problems into a 400 with a readable message instead of a 500.
 */
export const uploadProfilePhoto = (req: Request, res: Response, next: NextFunction) => {
    profilePhotoUpload.single("profilePhoto")(req, res, (error: unknown) => {
        if (error instanceof multer.MulterError) {
            return next(new AppError(status.BAD_REQUEST, MESSAGES[error.code] ?? "Couldn't read the uploaded photo."));
        }
        if (error) {
            return next(new AppError(status.BAD_GATEWAY, "Couldn't upload the photo right now. Please try again."));
        }
        next();
    });
};
