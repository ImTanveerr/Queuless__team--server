import multer from "multer";
import { CloudinaryStorage } from "multer-storage-cloudinary";
import { cloudinaryUpload } from "./cloudinary.config";

const storage = new CloudinaryStorage({
    cloudinary: cloudinaryUpload,
    params: async (req, file) => {
        const originalName = file.originalname;
        const extension = originalName.split(".").pop()?.toLocaleLowerCase();

        const fileNameWithoutExtension = originalName
            .split(".")
            .slice(0, -1)
            .join(".")
            .toLowerCase()
            .replace(/\s+/g, "-")
            // eslint-disable-next-line no-useless-escape
            .replace(/[^a-z0-9\-]/g, "");

        const uniqueName =
            Math.random().toString(36).substring(2)+
            "-"+
            Date.now()+
            "-"+
            fileNameWithoutExtension;

        const folder = extension === "pdf" ? "pdfs" : "images";


        return {
            folder : `ph-healthcare/${folder}`,
            public_id: uniqueName,
            resource_type : "auto"
        }
    }

})

export const multerUpload = multer({storage})

/** Profile photos: images only, at most 2 MB. */
export const PROFILE_PHOTO_MAX_BYTES = 2 * 1024 * 1024;
const PROFILE_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

export const profilePhotoUpload = multer({
    storage,
    limits: { fileSize: PROFILE_PHOTO_MAX_BYTES, files: 1 },
    fileFilter: (_req, file, callback) => {
        if (PROFILE_PHOTO_TYPES.includes(file.mimetype)) {
            callback(null, true);
        } else {
            callback(new multer.MulterError("LIMIT_UNEXPECTED_FILE", "profilePhoto"));
        }
    },
});

/** Patient profile uploads: a profile photo (image) and medical reports (PDF or image), 10 MB each. */
export const MEDICAL_REPORT_MAX_BYTES = 10 * 1024 * 1024;
const MEDICAL_REPORT_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];

export const patientFilesUpload = multer({
    storage,
    limits: { fileSize: MEDICAL_REPORT_MAX_BYTES, files: 6 },
    fileFilter: (_req, file, callback) => {
        const allowed = file.fieldname === "profilePhoto" ? PROFILE_PHOTO_TYPES : MEDICAL_REPORT_TYPES;
        if (allowed.includes(file.mimetype)) {
            callback(null, true);
        } else {
            callback(new multer.MulterError("LIMIT_UNEXPECTED_FILE", file.fieldname));
        }
    },
});

/** Lab reports for prescribed tests: one PDF or image, 10 MB at most. */
export const labReportUpload = multer({
    storage,
    limits: { fileSize: MEDICAL_REPORT_MAX_BYTES, files: 1 },
    fileFilter: (_req, file, callback) => {
        if (MEDICAL_REPORT_TYPES.includes(file.mimetype)) {
            callback(null, true);
        } else {
            callback(new multer.MulterError("LIMIT_UNEXPECTED_FILE", file.fieldname));
        }
    },
});
