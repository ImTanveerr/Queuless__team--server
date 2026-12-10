import { Router } from "express";
import { AdminRoutes } from "../module/admin/admin.route";
import { AppointmentRoutes } from "../module/appointment/appointment.route";
import { AuthRoutes } from "../module/auth/auth.route";
import { AvailabilityRoutes } from "../module/availability/availability.route";
import { DiagnosticRoutes } from "../module/diagnostic/diagnostic.route";
import { QueueRoutes } from "../module/queue/queue.route";
import { DoctorRoutes } from "../module/doctor/doctor.route";
import { NotificationRoutes } from "../module/notification/notification.route";
import { PatientRoutes } from "../module/patient/patient.route";
import { PaymentRoutes } from "../module/payment/payment.route";
import { PrescriptionRoutes } from "../module/prescription/prescription.route";
import { ReviewRoutes } from "../module/review/review.route";
import { SpecialtyRoutes } from "../module/specialty/specialty.route";
import { StatsRoutes } from "../module/stats/stats.route";
import { UserRoutes } from "../module/user/user.route";

const router = Router();

router.use("/auth", AuthRoutes);
router.use("/specialties", SpecialtyRoutes)
router.use("/users", UserRoutes)
router.use("/patients", PatientRoutes)
router.use("/doctors", DoctorRoutes)
router.use("/admins", AdminRoutes)
router.use("/availability", AvailabilityRoutes)
router.use("/appointments", AppointmentRoutes)
router.use("/prescriptions", PrescriptionRoutes)
router.use("/diagnostics", DiagnosticRoutes)
router.use("/queue", QueueRoutes)
router.use("/reviews", ReviewRoutes)
router.use("/stats", StatsRoutes)
router.use("/payments", PaymentRoutes)
router.use("/notifications", NotificationRoutes)


export const IndexRoutes = router;