import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { checkAuth } from "../../middleware/checkAuth";
import { validateRequest } from "../../middleware/validateRequest";
import { UserController } from "./user.controller";
import { uploadProfilePhoto } from "../../middleware/uploadProfilePhoto";
import { createDoctorZodSchema, updateMyProfileZodSchema } from "./user.validation";




const router = Router();


router.post("/create-doctor",
    checkAuth(Role.ADMIN, Role.SUPER_ADMIN),

    //     (req: Request, res: Response, next: NextFunction) => {

    //     const parsedResult = createDoctorZodSchema.safeParse(req.body);

    //     if (!parsedResult.success) {
    //         next(parsedResult.error)
    //     }

    //     //sanitizing the data
    //     req.body = parsedResult.data;

    //     next()

    // }, 

    validateRequest(createDoctorZodSchema),

    UserController.createDoctor);


router.post("/create-admin",
    checkAuth(Role.SUPER_ADMIN, Role.ADMIN),
    UserController.createAdmin);

// Any signed-in user: edit own name/contact/address and profile photo (multipart, field "profilePhoto").
router.patch("/me",
    checkAuth(Role.SUPER_ADMIN, Role.ADMIN, Role.DOCTOR, Role.PATIENT),
    uploadProfilePhoto,
    validateRequest(updateMyProfileZodSchema),
    UserController.updateMyProfile);

export const UserRoutes = router;