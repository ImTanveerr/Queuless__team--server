import { NextFunction, Request, Response } from "express";
import { checkAuth } from "./checkAuth";

/**
 * For public routes that return more to signed-in users: sets req.user when the request carries a
 * valid session, and otherwise just continues as an anonymous request (never blocks).
 */
export const optionalAuth = (req: Request, res: Response, next: NextFunction) => {
    checkAuth()(req, res, () => next());
};
