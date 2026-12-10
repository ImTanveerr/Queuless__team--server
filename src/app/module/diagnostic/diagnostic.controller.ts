import { Request, Response } from "express";
import status from "http-status";
import { IRequestUser } from "../../interfaces/requestUser.interface";
import { catchAsync } from "../../shared/catchAsync";
import { sendResponse } from "../../shared/sendResponse";
import { DiagnosticLabService } from "./diagnostic.lab.service";
import { DiagnosticService } from "./diagnostic.service";

const send = (res: Response, message: string, data: unknown, code: number = status.OK) =>
    sendResponse(res, { success: true, httpStatusCode: code, message, data });

const getTests = catchAsync(async (req: Request, res: Response) => {
    const result = await DiagnosticService.getTests(req.user as IRequestUser, req.query as Record<string, string>);
    send(res, "Diagnostic tests retrieved", result);
});

const createTest = catchAsync(async (req: Request, res: Response) => {
    send(res, "Diagnostic test created", await DiagnosticService.createTest(req.body), status.CREATED);
});

const updateTest = catchAsync(async (req: Request, res: Response) => {
    send(res, "Diagnostic test updated", await DiagnosticService.updateTest(req.params.id as string, req.body));
});

const deleteTest = catchAsync(async (req: Request, res: Response) => {
    send(res, "Diagnostic test deleted", await DiagnosticService.deleteTest(req.params.id as string));
});

const getMyTests = catchAsync(async (req: Request, res: Response) => {
    send(res, "Your diagnostic tests", await DiagnosticService.getMyTests(req.user as IRequestUser));
});

const createCheckout = catchAsync(async (req: Request, res: Response) => {
    const result = await DiagnosticService.createCheckout(req.user as IRequestUser, req.params.prescriptionId as string);
    send(res, "Checkout created", result);
});

const verifySession = catchAsync(async (req: Request, res: Response) => {
    const result = await DiagnosticService.verifySession(req.params.sessionId as string, req.user as IRequestUser);
    send(res, "Payment checked", result);
});

const getOrders = catchAsync(async (req: Request, res: Response) => {
    send(res, "Diagnostic test orders", await DiagnosticService.getOrders(req.query as Record<string, string>));
});

// ---- price list, payments, invoices, lab progress
const getPublicCatalog = catchAsync(async (_req: Request, res: Response) => {
    send(res, "Diagnostic test price list", await DiagnosticLabService.getPublicCatalog());
});

const recordCashPayment = catchAsync(async (req: Request, res: Response) => {
    const result = await DiagnosticLabService.recordCashPayment(req.params.prescriptionId as string, req.user as IRequestUser, req.body.note);
    send(res, result.emailed ? "Cash payment recorded and invoice emailed" : "Cash payment recorded (the invoice email couldn't be sent)", result);
});

const refundPayment = catchAsync(async (req: Request, res: Response) => {
    const result = await DiagnosticLabService.refundPayment(req.params.prescriptionId as string, req.user as IRequestUser, req.body.reason);
    send(res, result.emailed ? "Payment refunded and the patient was emailed" : "Payment refunded (the email couldn't be sent)", result);
});

/** Streams the invoice PDF so the browser shows it inline. */
const getInvoicePdf = catchAsync(async (req: Request, res: Response) => {
    const { pdf, fileName } = await DiagnosticLabService.getInvoicePdf(req.params.prescriptionId as string, req.user as IRequestUser);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${fileName}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(pdf);
});

const resendInvoice = catchAsync(async (req: Request, res: Response) => {
    send(res, "Invoice emailed to the patient", await DiagnosticLabService.resendInvoice(req.params.prescriptionId as string));
});

const setTestStatus = catchAsync(async (req: Request, res: Response) => {
    send(res, "Test status updated", await DiagnosticLabService.setTestStatus(req.params.testId as string, req.body.status));
});

const uploadReport = catchAsync(async (req: Request, res: Response) => {
    const result = await DiagnosticLabService.uploadReport(req.params.testId as string, req.file as { path: string; originalname: string } | undefined);
    send(res, "Report uploaded and the patient was notified", result);
});

const removeReport = catchAsync(async (req: Request, res: Response) => {
    send(res, "Report removed", await DiagnosticLabService.removeReport(req.params.testId as string));
});

const getReportViewUrl = catchAsync(async (req: Request, res: Response) => {
    send(res, "Report link created", await DiagnosticLabService.getReportViewUrl(req.params.testId as string, req.user as IRequestUser));
});

export const DiagnosticController = {
    getPublicCatalog,
    recordCashPayment,
    refundPayment,
    getInvoicePdf,
    resendInvoice,
    setTestStatus,
    uploadReport,
    removeReport,
    getReportViewUrl,
    getTests,
    createTest,
    updateTest,
    deleteTest,
    getMyTests,
    createCheckout,
    verifySession,
    getOrders,
};
