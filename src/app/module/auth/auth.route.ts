import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { checkAuth } from "../../middleware/checkAuth";
import { codeLimiter, loginLimiter, registerLimiter } from "../../middleware/rateLimiter";
import { AuthController } from "./auth.controller";

const router = Router()

router.post("/register", registerLimiter, AuthController.registerPatient)
router.post("/login", loginLimiter, AuthController.loginUser)
router.get("/me", checkAuth(Role.ADMIN, Role.DOCTOR, Role.PATIENT, Role.SUPER_ADMIN), AuthController.getMe)
router.post("/refresh-token", AuthController.getNewToken)
router.post("/change-password", checkAuth(Role.ADMIN, Role.DOCTOR, Role.PATIENT, Role.SUPER_ADMIN), codeLimiter, AuthController.changePassword)
router.post("/logout", checkAuth(Role.ADMIN, Role.DOCTOR, Role.PATIENT, Role.SUPER_ADMIN), AuthController.logoutUser)
router.post("/verify-email", codeLimiter, AuthController.verifyEmail)
router.post("/forget-password", codeLimiter, AuthController.forgetPassword)
router.post("/reset-password", codeLimiter, AuthController.resetPassword)

router.get("/login/google", AuthController.googleLogin);
router.get("/google/success", AuthController.googleLoginSuccess);
router.get("/oauth/error", AuthController.handleOAuthError);

export const AuthRoutes = router;