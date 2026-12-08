import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { checkAuth } from "../../middleware/checkAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { PaymentValidation } from "./payment.validation";
import { PaymentController } from "./payment.controller";

const router = Router();

// The Stripe webhook itself is mounted in app.ts (it needs the raw request body).

// Success page fallback: confirm a Checkout session with Stripe and record the payment.
router.get("/verify-session/:sessionId", checkAuth(Role.PATIENT), PaymentController.verifyCheckoutSession);

// Short-lived link to view the invoice PDF stored on Cloudinary (patients: their own; admins: any).
router.get("/invoice/:appointmentId", checkAuth(Role.PATIENT, Role.ADMIN, Role.SUPER_ADMIN), PaymentController.getInvoiceViewUrl);

// ---- Admin only: monitor payments and act on them ----
const admin = checkAuth(Role.ADMIN, Role.SUPER_ADMIN);
router.get("/", admin, PaymentController.getAllPayments);
router.get("/summary", admin, PaymentController.getPaymentSummary);
router.get("/:id", admin, PaymentController.getPaymentById);
router.post("/:id/sync", admin, PaymentController.syncWithStripe);
router.post("/:id/record-cash", admin, validateRequest(PaymentValidation.recordCashPaymentZodSchema), PaymentController.recordCashPayment);
router.post("/:id/refund", admin, validateRequest(PaymentValidation.refundPaymentZodSchema), PaymentController.refundPayment);
router.post("/:id/resend-invoice", admin, PaymentController.resendInvoice);

export const PaymentRoutes = router;
