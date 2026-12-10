import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { bearer, emailOTP } from "better-auth/plugins";
import { Role, UserStatus } from "../../generated/prisma/enums";
import { envVars } from "../config/env";
import { sendEmail } from "../utils/email";
import { clinicInfo } from "../utils/pdfDocument";
import { roleLabel, staffInvites } from "../utils/staffInvite";
import { prisma } from "./prisma";
// If your Prisma file is located elsewhere, you can change the path

/** How long an emailed 6-digit code (verification or password reset) stays valid. */
export const OTP_EXPIRES_MINUTES = 10;

export const auth = betterAuth({
    baseURL: envVars.BETTER_AUTH_URL,
    secret: envVars.BETTER_AUTH_SECRET,
    database: prismaAdapter(prisma, {
        provider: "postgresql", // or "mysql", "postgresql", ...etc
    }),

    emailAndPassword: {
        enabled: true,
        requireEmailVerification: true,
    },

    // Better Auth's own endpoints (/api/auth/*) can be called directly, bypassing the API's
    // limiter, so they get the same brute-force limits. The app's internal auth.api calls aren't limited.
    rateLimit: {
        enabled: true,
        window: 60,
        max: 100,
        customRules: {
            "/sign-in/email": { window: 15 * 60, max: 10 },
            "/sign-up/email": { window: 60 * 60, max: 5 },
            "/email-otp/*": { window: 15 * 60, max: 5 },
            "/forget-password/*": { window: 15 * 60, max: 5 },
            "/reset-password/*": { window: 15 * 60, max: 5 },
        },
    },

    socialProviders:{
        google:{
            clientId: envVars.GOOGLE_CLIENT_ID,
            clientSecret: envVars.GOOGLE_CLIENT_SECRET,
            // callbackUrl: envVars.GOOGLE_CALLBACK_URL,
            mapProfileToUser: ()=>{
                return {
                    role : Role.PATIENT,
                    status : UserStatus.ACTIVE,
                    needPasswordChange : false,
                    emailVerified : true,
                    isDeleted : false,
                    deletedAt : null,
                }
            }
        }
    },

    emailVerification:{
        sendOnSignUp: true,
        sendOnSignIn: true,
        autoSignInAfterVerification: true,
    },

    user: {
        additionalFields: {
            role: {
                type: "string",
                required: true,
                defaultValue: Role.PATIENT
            },

            status: {
                type: "string",
                required: true,
                defaultValue: UserStatus.ACTIVE
            },

            needPasswordChange: {
                type: "boolean",
                required: true,
                defaultValue: false
            },

            isDeleted: {
                type: "boolean",
                required: true,
                defaultValue: false
            },

            deletedAt: {
                type: "date",
                required: false,
                defaultValue: null
            },
        }
    },

    plugins: [
        bearer(),
        emailOTP({
            overrideDefaultEmailVerification: true,
            async sendVerificationOTP({email, otp, type}) {
                const loginBase = envVars.FRONTEND_URL;

                if(type === "email-verification"){
                  // Accounts created by an admin get one welcome email (temporary password + code).
                  const invite = staffInvites.get(email);
                  if (invite?.stage === "creating") {
                    return; // The welcome email follows once the account is fully created.
                  }
                  if (invite?.stage === "ready") {
                    staffInvites.clear(email);
                    // Awaited and allowed to fail, so the admin can be told the email didn't go out.
                    await sendEmail({
                        to : email,
                        subject : `Your ${clinicInfo.name} ${roleLabel(invite.role).toLowerCase()} account is ready`,
                        templateName : "staffWelcome",
                        templateData : {
                            appName : clinicInfo.name,
                            name : invite.name,
                            role : roleLabel(invite.role),
                            email,
                            temporaryPassword : invite.temporaryPassword,
                            otp,
                            expiresInMinutes : OTP_EXPIRES_MINUTES,
                            verifyUrl : `${loginBase}/verify-email?email=${encodeURIComponent(email)}`,
                            loginUrl : `${loginBase}/login?email=${encodeURIComponent(email)}`,
                            supportEmail : clinicInfo.email,
                        },
                    });
                    return;
                  }

                  const user = await prisma.user.findUnique({
                    where : {
                        email,
                    }
                  })

                   if(!user){
                    console.error(`User with email ${email} not found. Cannot send verification OTP.`);
                    return;
                   }

                   if(user && user.role === Role.SUPER_ADMIN){
                    console.log(`User with email ${email} is a super admin. Skipping sending verification OTP.`);
                    return;
                   }

                    if (user && !user.emailVerified){
                    await sendEmail({
                        to : email,
                        subject : `${otp} is your ${clinicInfo.name} verification code`,
                        templateName : "otp",
                        templateData : {
                            appName : clinicInfo.name,
                            purpose : "verify",
                            name : user.name,
                            otp,
                            expiresInMinutes : OTP_EXPIRES_MINUTES,
                            actionUrl : `${loginBase}/verify-email?email=${encodeURIComponent(email)}`,
                            supportEmail : clinicInfo.email,
                        }
                    }).catch((error) => console.error("Failed to send verification code:", error));
                  }
                }else if(type === "forget-password"){
                    const user = await prisma.user.findUnique({
                        where : {
                            email,
                        }
                    })

                    if(user){
                        await sendEmail({
                            to : email,
                            subject : `${otp} is your ${clinicInfo.name} password reset code`,
                            templateName : "otp",
                            templateData : {
                                appName : clinicInfo.name,
                                purpose : "reset",
                                name : user.name,
                                otp,
                                expiresInMinutes : OTP_EXPIRES_MINUTES,
                                actionUrl : `${loginBase}/reset-password?email=${encodeURIComponent(email)}`,
                                supportEmail : clinicInfo.email,
                            }
                        }).catch((error) => console.error("Failed to send password reset code:", error));
                    }
                }
            },
            expiresIn : OTP_EXPIRES_MINUTES * 60,
            otpLength : 6,
        })
    ],

    session: {
        expiresIn: 60 * 60 * 24, // 1 day in seconds (was 60*60*60*24 = 60 days)
        updateAge: 60 * 60 * 24, // 1 day in seconds
        cookieCache: {
            enabled: true,
            maxAge: 60 * 60 * 24, // 1 day in seconds
        }
    },

    redirectURLs:{
        signIn : `${envVars.BETTER_AUTH_URL}/api/v1/auth/google/success`,
    },

    trustedOrigins: [process.env.BETTER_AUTH_URL || "http://localhost:5000", envVars.FRONTEND_URL],

    advanced: {
        // disableCSRFCheck: true,
        useSecureCookies : false,
        cookies:{
            state:{
                attributes:{
                    sameSite: "none",
                    secure: true,
                    httpOnly: true,
                    path: "/",
                }
            },
            sessionToken:{
                attributes:{
                    sameSite: "none",
                    secure: true,
                    httpOnly: true,
                    path: "/",
                }
            }
        }
    }

});