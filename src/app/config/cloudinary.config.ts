import { v2 as cloudinary, UploadApiResponse } from "cloudinary";
import status from "http-status";
import AppError from "../errorHelpers/AppError";
import { envVars } from "./env";

cloudinary.config({
    cloud_name: envVars.CLOUDINARY.CLOUDINARY_CLOUD_NAME,
    api_key: envVars.CLOUDINARY.CLOUDINARY_API_KEY,
    api_secret: envVars.CLOUDINARY.CLOUDINARY_API_SECRET,
})

export const uploadFileToCloudinary = async (
    buffer : Buffer,
    fileName: string,
) : Promise<UploadApiResponse> =>{

    if(!buffer || !fileName) {
        throw new AppError(status.BAD_REQUEST, "File buffer and file name are required for upload");
    }

    const extension = fileName.split(".").pop()?.toLocaleLowerCase();

    const fileNameWithoutExtension = fileName
        .split(".")
        .slice(0, -1)
        .join(".")
        .toLowerCase()
        .replace(/\s+/g, "-")
        // eslint-disable-next-line no-useless-escape
        .replace(/[^a-z0-9\-]/g, "");

    const uniqueName =
        Math.random().toString(36).substring(2) +
        "-" +
        Date.now() +
        "-" +
        fileNameWithoutExtension;

    const folder = extension === "pdf" ? "pdfs" : "images";


    return new Promise((resolve, reject) => {
        cloudinary.uploader.upload_stream(
            {
                resource_type: "auto",
                public_id: `ph-healthcare/${folder}/${uniqueName}`,
                folder : `ph-healthcare/${folder}`,
            },
            (error, result) => {
                if(error){
                    return reject(new AppError(status.INTERNAL_SERVER_ERROR, "Failed to upload file to Cloudinary"));
                }
                resolve(result as UploadApiResponse);
            }
        ).end(buffer);
    })


}

/**
 * Uploads a generated PDF (invoice, prescription) as a "raw" file, so Cloudinary keeps it as-is.
 * Stored under ph-healthcare/<folder>/<name>.pdf; returns the upload result (secure_url is saved).
 */
export const uploadPdfToCloudinary = async (
    buffer: Buffer,
    folder: "invoices" | "prescriptions",
    name: string,
): Promise<UploadApiResponse> => {
    const safeName = name.toLowerCase().replace(/[^a-z0-9-]/g, "-");
    return new Promise((resolve, reject) => {
        cloudinary.uploader.upload_stream(
            {
                resource_type: "raw",
                public_id: `ph-healthcare/${folder}/${safeName}-${Date.now()}.pdf`,
                overwrite: true,
            },
            (error, result) => {
                if (error || !result) {
                    return reject(new AppError(status.INTERNAL_SERVER_ERROR, "Failed to upload PDF to Cloudinary"));
                }
                resolve(result);
            }
        ).end(buffer);
    });
}

/**
 * Splits a Cloudinary delivery URL into its resource type and public id.
 * https://res.cloudinary.com/<cloud>/<image|raw|video>/upload/v123/<public_id>
 * Image public ids exclude the extension; raw public ids include it.
 */
export const parseCloudinaryUrl = (url: string) => {
    const match = url.match(/\/(image|raw|video)\/upload\/(?:[^/]+\/)*?v\d+\/(.+)$/);
    if (!match) return null;
    const resourceType = match[1] as "image" | "raw" | "video";
    const path = decodeURIComponent(match[2]);
    if (resourceType === "raw") return { resourceType, publicId: path, format: "" };
    const dot = path.lastIndexOf(".");
    return dot > 0
        ? { resourceType, publicId: path.slice(0, dot), format: path.slice(dot + 1) }
        : { resourceType, publicId: path, format: "" };
}

/**
 * A short-lived signed link that shows a stored PDF in the browser.
 * The account blocks plain PDF delivery ("Allow delivery of PDF and ZIP files" is off), which makes
 * the saved secure_url answer 401; Cloudinary's authenticated download API still serves the file,
 * inline, with this link.
 */
export const getSignedPdfViewUrl = (storedUrl: string, expiresInSeconds = 600) => {
    const parsed = parseCloudinaryUrl(storedUrl);
    if (!parsed) return null;
    return cloudinary.utils.private_download_url(parsed.publicId, parsed.format, {
        resource_type: parsed.resourceType,
        type: "upload",
        expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
    });
}

export const deleteFileFromCloudinary = async (url : string) => {
    try {
        const parsed = parseCloudinaryUrl(url);
        if (parsed) {
            await cloudinary.uploader.destroy(parsed.publicId, { resource_type: parsed.resourceType });
            console.log(`File ${parsed.publicId} deleted from cloudinary`);
        }
    } catch (error) {
        console.error("Error deleting file from Cloudinary:", error);
        throw new AppError(status.INTERNAL_SERVER_ERROR, "Failed to delete file from Cloudinary");
    }
}


export const cloudinaryUpload = cloudinary;
/**
 * A link that opens a stored file in the browser: PDFs (which this account won't serve publicly)
 * get a short-lived signed link, images their stored link. Null if the link isn't a Cloudinary file.
 */
export const getStoredFileViewUrl = (storedUrl: string) => {
    const parsed = parseCloudinaryUrl(storedUrl);
    if (!parsed) return null;
    const isPdf = parsed.resourceType === "raw" || parsed.format.toLowerCase() === "pdf";
    return isPdf ? getSignedPdfViewUrl(storedUrl) : storedUrl;
}
