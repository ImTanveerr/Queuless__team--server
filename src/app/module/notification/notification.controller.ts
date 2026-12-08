import { Request, Response } from "express";
import httpStatus from "http-status";
import { catchAsync } from "../../shared/catchAsync";
import { sendResponse } from "../../shared/sendResponse";
import { NotificationService } from "./notification.service";

const getMyNotifications = catchAsync(async (req: Request, res: Response) => {
    const result = await NotificationService.getMyNotifications(req.user, req.query as Record<string, string>);
    sendResponse(res, { httpStatusCode: httpStatus.OK, success: true, message: "Notifications retrieved", data: result });
});

const getUnreadCount = catchAsync(async (req: Request, res: Response) => {
    const result = await NotificationService.getUnreadCount(req.user);
    sendResponse(res, { httpStatusCode: httpStatus.OK, success: true, message: "Unread count retrieved", data: result });
});

const markAsRead = catchAsync(async (req: Request, res: Response) => {
    const result = await NotificationService.markAsRead(String(req.params.id), req.user);
    sendResponse(res, { httpStatusCode: httpStatus.OK, success: true, message: "Notification marked as read", data: result });
});

const markAllAsRead = catchAsync(async (req: Request, res: Response) => {
    const result = await NotificationService.markAllAsRead(req.user);
    sendResponse(res, { httpStatusCode: httpStatus.OK, success: true, message: "All notifications marked as read", data: result });
});

const deleteNotification = catchAsync(async (req: Request, res: Response) => {
    const result = await NotificationService.deleteNotification(String(req.params.id), req.user);
    sendResponse(res, { httpStatusCode: httpStatus.OK, success: true, message: "Notification deleted", data: result });
});

export const NotificationController = { getMyNotifications, getUnreadCount, markAsRead, markAllAsRead, deleteNotification };
