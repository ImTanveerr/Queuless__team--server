import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { checkAuth } from "../../middleware/checkAuth";
import { uploadLabReport } from "../../middleware/uploadLabReport";
import { validateRequest } from "../../middleware/validateRequest";
import { DiagnosticController } from "./diagnostic.controller";
import { DiagnosticValidation } from "./diagnostic.validation";

const router = Router();
const admin = checkAuth(Role.ADMIN, Role.SUPER_ADMIN);

// Public price list (no sign-in): active tests only.
router.get("/catalog", DiagnosticController.getPublicCatalog);

// Catalog: everyone signed in can read it (doctors and patients see active tests only).
router.get("/tests", checkAuth(Role.ADMIN, Role.SUPER_ADMIN, Role.DOCTOR, Role.PATIENT), DiagnosticController.getTests);
router.post("/tests", admin, validateRequest(DiagnosticValidation.createDiagnosticTestZodSchema), DiagnosticController.createTest);
router.patch("/tests/:id", admin, validateRequest(DiagnosticValidation.updateDiagnosticTestZodSchema), DiagnosticController.updateTest);
router.delete("/tests/:id", admin, DiagnosticController.deleteTest);

// Patient: their prescribed tests, and paying for them with Stripe.
router.get("/my-tests", checkAuth(Role.PATIENT), DiagnosticController.getMyTests);
router.post("/my-tests/:prescriptionId/checkout", checkAuth(Role.PATIENT), DiagnosticController.createCheckout);
router.get("/verify-session/:sessionId", checkAuth(Role.PATIENT), DiagnosticController.verifySession);

// Admin: every prescription's tests and whether they're paid.
router.get("/orders", admin, DiagnosticController.getOrders);
router.post("/orders/:prescriptionId/record-cash", admin, validateRequest(DiagnosticValidation.recordCashZodSchema), DiagnosticController.recordCashPayment);
router.post("/orders/:prescriptionId/refund", admin, validateRequest(DiagnosticValidation.refundZodSchema), DiagnosticController.refundPayment);
router.post("/orders/:prescriptionId/resend-invoice", admin, DiagnosticController.resendInvoice);
// The invoice PDF: patients their own, admins any.
router.get("/orders/:prescriptionId/invoice", checkAuth(Role.PATIENT, Role.ADMIN, Role.SUPER_ADMIN), DiagnosticController.getInvoicePdf);

// Lab progress on each prescribed test.
router.patch("/ordered-tests/:testId/status", admin, validateRequest(DiagnosticValidation.testStatusZodSchema), DiagnosticController.setTestStatus);
router.post("/ordered-tests/:testId/report", admin, uploadLabReport, DiagnosticController.uploadReport);
router.delete("/ordered-tests/:testId/report", admin, DiagnosticController.removeReport);
router.get("/ordered-tests/:testId/report/view", checkAuth(Role.PATIENT, Role.DOCTOR, Role.ADMIN, Role.SUPER_ADMIN), DiagnosticController.getReportViewUrl);

export const DiagnosticRoutes = router;
