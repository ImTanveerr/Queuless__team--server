import express from "express";
import { Role } from "../../../generated/prisma/enums";
import { checkAuth } from "../../middleware/checkAuth";
import { NotificationController } from "./notification.controller";

const router = express.Router();
const anyUser = checkAuth(Role.SUPER_ADMIN, Role.ADMIN, Role.DOCTOR, Role.PATIENT);

// Every route is scoped to the logged-in user's own notifications.
router.get("/", anyUser, NotificationController.getMyNotifications);
router.get("/unread-count", anyUser, NotificationController.getUnreadCount);
router.patch("/read-all", anyUser, NotificationController.markAllAsRead);
router.patch("/:id/read", anyUser, NotificationController.markAsRead);
router.delete("/:id", anyUser, NotificationController.deleteNotification);

export const NotificationRoutes = router;
