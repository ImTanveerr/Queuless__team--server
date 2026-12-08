import { Role } from "../../generated/prisma/enums";

/**
 * Welcome emails for accounts an admin creates (doctors, admins).
 *
 * Signing the account up makes Better Auth email a verification code straight away. For a staff
 * account that email is held back while the profile is being created; once everything is saved, a
 * fresh code is requested and goes out together with the temporary password in one welcome email.
 * If creation fails, nothing is sent. Entries live only in memory, for the length of one request.
 */
type Invite =
    | { stage: "creating" }
    | { stage: "ready"; name: string; role: Role; temporaryPassword: string };

const invites = new Map<string, Invite>();
const key = (email: string) => email.trim().toLowerCase();

export const staffInvites = {
    /** Call before signing the account up: holds back the sign-up code email. */
    begin: (email: string) => void invites.set(key(email), { stage: "creating" }),
    /** Call once the account is fully created, right before requesting the welcome code. */
    ready: (email: string, details: { name: string; role: Role; temporaryPassword: string }) =>
        void invites.set(key(email), { stage: "ready", ...details }),
    get: (email: string) => invites.get(key(email)),
    clear: (email: string) => void invites.delete(key(email)),
};

export const roleLabel = (role: Role) =>
    role === Role.DOCTOR ? "Doctor" : role === Role.SUPER_ADMIN ? "Super admin" : "Admin";
