import status from "http-status";
import { isTextingEnabled, sendText } from "../../utils/sms";
import { NotificationLevel, NotificationType, Role, UserStatus } from "../../../generated/prisma/enums";
import AppError from "../../errorHelpers/AppError";
import { IRequestUser } from "../../interfaces/requestUser.interface";
import { prisma } from "../../lib/prisma";

export interface INotificationInput {
    userId: string;
    type: NotificationType;
    level?: NotificationLevel;
    title: string;
    message: string;
    link?: string;
    /** Notifications with the same key are created only once (used by reminders). */
    dedupeKey?: string;
    /**
     * Also text this to the user's phone (SMS/WhatsApp, see utils/sms.ts). Sent only if the
     * notification was actually stored, so a deduplicated reminder is never texted twice.
     */
    sms?: { to: string | null | undefined; text: string };
}

/**
 * Stores notifications. Never throws: a notification problem must not undo a booking, a payment
 * or a refund — it is logged and the caller carries on.
 */
const notify = async (input: INotificationInput | INotificationInput[]) => {
    const rows = (Array.isArray(input) ? input : [input]).filter((n) => n.userId);
    if (!rows.length) return 0;
    try {
        // `sms` isn't a column: store everything else.
        const data = rows.map((row) => {
            const stored = { ...row };
            delete stored.sms;
            return stored;
        });
        const texts = rows.filter((row) => row.sms && isTextingEnabled());
        if (!texts.length) {
            const result = await prisma.notification.createMany({ data, skipDuplicates: true });
            return result.count;
        }

        // Find out which rows were really inserted (duplicates are skipped) before texting.
        const created = await prisma.notification.createManyAndReturn({
            data,
            skipDuplicates: true,
            select: { dedupeKey: true },
        });
        const createdKeys = new Set(created.map((row) => row.dedupeKey));
        await Promise.allSettled(
            texts
                .filter((row) => !row.dedupeKey || createdKeys.has(row.dedupeKey))
                .map((row) => sendText(row.sms!.to, row.sms!.text)),
        );
        return created.length;
    } catch (error) {
        console.error("Couldn't store notification(s):", (error as Error).message);
        return 0;
    }
};

/** Sends the same notification to every active admin and super admin. */
const notifyAdmins = async (input: Omit<INotificationInput, "userId">) => {
    try {
        const admins = await prisma.user.findMany({
            where: { role: { in: [Role.ADMIN, Role.SUPER_ADMIN] }, isDeleted: false, status: UserStatus.ACTIVE },
            select: { id: true },
        });
        return notify(admins.map((admin) => ({ ...input, userId: admin.id })));
    } catch (error) {
        console.error("Couldn't notify admins:", (error as Error).message);
        return 0;
    }
};

// ------------------------------------------------------------------ API for the bell

const MAX_LIMIT = 50;

const getMyNotifications = async (user: IRequestUser, query: { limit?: string; cursor?: string; unread?: string }) => {
    const limit = Math.min(Math.max(Number(query.limit) || 15, 1), MAX_LIMIT);
    const where = { userId: user.userId, ...(query.unread === "true" ? { isRead: false } : {}) };

    // Cursor = id of the last item already shown. ids are UUIDv7 (time-ordered), so "older than"
    // is simply a smaller id.
    const [items, unreadCount] = await Promise.all([
        prisma.notification.findMany({
            where: { ...where, ...(query.cursor ? { id: { lt: query.cursor } } : {}) },
            orderBy: { id: "desc" },
            take: limit + 1,
            select: { id: true, type: true, level: true, title: true, message: true, link: true, isRead: true, createdAt: true },
        }),
        prisma.notification.count({ where: { userId: user.userId, isRead: false } }),
    ]);

    const hasMore = items.length > limit;
    const page = hasMore ? items.slice(0, limit) : items;
    return { items: page, unreadCount, nextCursor: hasMore ? page[page.length - 1].id : null };
};

const getUnreadCount = async (user: IRequestUser) => ({
    unreadCount: await prisma.notification.count({ where: { userId: user.userId, isRead: false } }),
});

const markAsRead = async (id: string, user: IRequestUser) => {
    const result = await prisma.notification.updateMany({
        where: { id, userId: user.userId, isRead: false },
        data: { isRead: true, readAt: new Date() },
    });
    if (result.count === 0) {
        const exists = await prisma.notification.count({ where: { id, userId: user.userId } });
        if (!exists) throw new AppError(status.NOT_FOUND, "Notification not found");
    }
    return getUnreadCount(user);
};

const markAllAsRead = async (user: IRequestUser) => {
    const result = await prisma.notification.updateMany({
        where: { userId: user.userId, isRead: false },
        data: { isRead: true, readAt: new Date() },
    });
    return { updated: result.count, unreadCount: 0 };
};

const deleteNotification = async (id: string, user: IRequestUser) => {
    const result = await prisma.notification.deleteMany({ where: { id, userId: user.userId } });
    if (result.count === 0) throw new AppError(status.NOT_FOUND, "Notification not found");
    return getUnreadCount(user);
};

/** Keeps the table small: read notifications older than 90 days are removed by the daily job. */
const purgeOldNotifications = async () => {
    const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const result = await prisma.notification.deleteMany({ where: { isRead: true, createdAt: { lt: cutoff } } });
    return result.count;
};

export const NotificationService = {
    notify,
    notifyAdmins,
    getMyNotifications,
    getUnreadCount,
    markAsRead,
    markAllAsRead,
    deleteNotification,
    purgeOldNotifications,
};
