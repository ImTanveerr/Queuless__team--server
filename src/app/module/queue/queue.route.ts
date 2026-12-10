import { Router } from "express";
import { QueueController } from "./queue.controller";

const router = Router();

// Public on purpose: the waiting-room screen runs without a login. Serial numbers only.
router.get("/:doctorId", QueueController.getQueue);
router.get("/:doctorId/stream", QueueController.streamQueue);

export const QueueRoutes = router;
