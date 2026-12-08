/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextFunction, Request, Response } from "express";
import status from "http-status";
import { Role, UserStatus } from "../../generated/prisma/enums";
import { envVars } from "../config/env";
import AppError from "../errorHelpers/AppError";
import { prisma } from "../lib/prisma";
import { CookieUtils } from "../utils/cookie";
import { jwtUtils } from "../utils/jwt";

/**
 * Requires a live session AND a valid access token for the same user, and (optionally) one of
 * the given roles. Sets req.user on success.
 *
 * Responses: 401 when not signed in / session ended / token invalid, 403 when the role is wrong
 * or the account is blocked.
 */
export const checkAuth = (...authRoles: Role[]) => async (req: Request, res: Response, next: NextFunction) => {
    try {
        const sessionToken = CookieUtils.getCookie(req, "better-auth.session_token");
        const accessToken = CookieUtils.getCookie(req, "accessToken");

        if (!sessionToken || !accessToken) {
            throw new AppError(status.UNAUTHORIZED, "Please log in to continue.");
        }

        const session = await prisma.session.findFirst({
            where: { token: sessionToken, expiresAt: { gt: new Date() } },
            include: { user: true },
        });

        // A missing session means the user logged out (or it expired): the access token alone
        // must not keep working until it expires.
        if (!session?.user) {
            throw new AppError(status.UNAUTHORIZED, "Your session has ended. Please log in again.");
        }

        const verifiedToken = jwtUtils.verifyToken(accessToken, envVars.ACCESS_TOKEN_SECRET);
        if (!verifiedToken.success || !verifiedToken.data) {
            throw new AppError(status.UNAUTHORIZED, "Your login has expired. Please log in again.");
        }

        const user = session.user;

        // Both credentials must belong to the same account.
        if (verifiedToken.data.userId && verifiedToken.data.userId !== user.id) {
            throw new AppError(status.UNAUTHORIZED, "Invalid session. Please log in again.");
        }

        if (user.isDeleted || user.status === UserStatus.DELETED) {
            throw new AppError(status.UNAUTHORIZED, "This account no longer exists.");
        }
        if (user.status === UserStatus.BLOCKED) {
            throw new AppError(status.FORBIDDEN, "This account has been blocked. Please contact support.");
        }

        // Role comes from the database, not the token, so role changes apply immediately.
        if (authRoles.length > 0 && !authRoles.includes(user.role)) {
            throw new AppError(status.FORBIDDEN, "You don't have permission to do this.");
        }

        // Tell the client when the session is close to expiring (last 20% of its lifetime).
        const lifetime = session.expiresAt.getTime() - session.createdAt.getTime();
        const remaining = session.expiresAt.getTime() - Date.now();
        if (lifetime > 0 && remaining / lifetime < 0.2) {
            res.setHeader("X-Session-Refresh", "true");
            res.setHeader("X-Session-Expires-At", session.expiresAt.toISOString());
            res.setHeader("X-Time-Remaining", remaining.toString());
        }

        req.user = {
            userId: user.id,
            role: user.role,
            email: user.email,
        };

        next();
    } catch (error: any) {
        next(error);
    }
};
