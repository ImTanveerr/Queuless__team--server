import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { checkAuth } from "../../middleware/checkAuth";
import { uploadPatientFiles } from "../../middleware/uploadPatientFiles";
import { validateRequest } from "../../middleware/validateRequest";
import { PatientController } from "./patient.controller";
import { updateMyPatientProfileMiddleware } from "./patient.middlewares";
import { PatientValidation } from "./patient.validation";

const router = Router();

router.patch("/update-my-profile",
    checkAuth(Role.PATIENT),
    uploadPatientFiles,
    updateMyPatientProfileMiddleware,
    validateRequest(PatientValidation.updatePatientProfileZodSchema),
    PatientController.updateMyProfile
)

// Short-lived link to view a medical report (the patient, admins, or a doctor who has seen the patient).
router.get("/reports/:reportId/view",
    checkAuth(Role.PATIENT, Role.DOCTOR, Role.ADMIN, Role.SUPER_ADMIN),
    PatientController.getMedicalReportViewUrl);

// Admin-only: monitor and manage patient accounts. (Block / unblock goes through
// PATCH /admins/change-user-status, which already enforces who may change whose status.)
router.get("/",
    checkAuth(Role.ADMIN, Role.SUPER_ADMIN),
    PatientController.getAllPatients);
router.get("/:id",
    checkAuth(Role.ADMIN, Role.SUPER_ADMIN),
    PatientController.getPatientById);
router.patch("/:id",
    checkAuth(Role.ADMIN, Role.SUPER_ADMIN),
    validateRequest(PatientValidation.adminUpdatePatientZodSchema),
    PatientController.updatePatient);
router.delete("/:id",
    checkAuth(Role.ADMIN, Role.SUPER_ADMIN),
    PatientController.deletePatient);

export const PatientRoutes = router;