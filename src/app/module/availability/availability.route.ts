import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { checkAuth } from "../../middleware/checkAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { AvailabilityController } from "./availability.controller";
import { AvailabilityValidation } from "./availability.validation";

const router = Router();

// Office hours + minutes per patient: anyone can read, only admins can change.
router.get("/settings", AvailabilityController.getSettings);
router.patch(
    "/settings",
    checkAuth(Role.ADMIN, Role.SUPER_ADMIN),
    validateRequest(AvailabilityValidation.updateClinicSettingsZodSchema),
    AvailabilityController.updateSettings,
);

// A doctor's own recurring weekly sessions.
router.get("/my", checkAuth(Role.DOCTOR), AvailabilityController.getMyAvailability);
router.put(
    "/my",
    checkAuth(Role.DOCTOR),
    validateRequest(AvailabilityValidation.replaceMyAvailabilityZodSchema),
    AvailabilityController.replaceMyAvailability,
);

// Admin overview of every doctor's week.
router.get("/doctors", checkAuth(Role.ADMIN, Role.SUPER_ADMIN), AvailabilityController.getAllDoctorsAvailability);

// Public: a doctor's upcoming bookable sessions with remaining serials.
router.get("/doctors/:doctorId/sessions", AvailabilityController.getDoctorSessions);

export const AvailabilityRoutes = router;
