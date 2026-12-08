 
/* eslint-disable @typescript-eslint/no-explicit-any */
import { Request, Response } from "express";
import status from "http-status";
import { envVars } from "../../config/env";
import { stripe } from "../../config/stripe.config";
import { catchAsync } from "../../shared/catchAsync";
import { sendResponse } from "../../shared/sendResponse";
import { PaymentAdminService } from "./payment.admin.service";
import { IAdminPaymentQuery } from "./payment.interface";
import { PaymentService } from "./payment.service";

const handleStripeWebhookEvent = catchAsync(async (req : Request, res : Response) => {
    const signature = req.headers['stripe-signature'] as string
    const webhookSecret = envVars.STRIPE.STRIPE_WEBHOOK_SECRET;

    if(!signature || !webhookSecret){
        console.error("Missing Stripe signature or webhook secret");
        return res.status(status.BAD_REQUEST).json({message : "Missing Stripe signature or webhook secret"})
    }

    let event;

    try {
        event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
    } catch (error : any) {
        console.error("Error processing Stripe webhook:", error);
        return res.status(status.BAD_REQUEST).json({message : "Error processing Stripe webhook"})
    }

    try {
        const result = await PaymentService.handlerStripeWebhookEvent(event);

        sendResponse(res, {
            httpStatusCode : status.OK,
            success : true,
            message : "Stripe webhook event processed successfully",
            data : result
        })
    } catch (error) {
        console.error("Error handling Stripe webhook event:", error);
        sendResponse(res, {
            httpStatusCode : status.INTERNAL_SERVER_ERROR,
            success : false,
            message : "Error handling Stripe webhook event"
        })
    }
})

const verifyCheckoutSession = catchAsync(async (req : Request, res : Response) => {
    const result = await PaymentService.verifyCheckoutSession(req.params.sessionId as string, req.user);

    sendResponse(res, {
        httpStatusCode : status.OK,
        success : true,
        message : result.paymentStatus === "PAID" ? "Payment confirmed" : "Payment not completed yet",
        data : result
    })
})

const getInvoiceViewUrl = catchAsync(async (req : Request, res : Response) => {
    const result = await PaymentService.getInvoiceViewUrl(req.params.appointmentId as string, req.user);
    sendResponse(res, {
        httpStatusCode : status.OK,
        success : true,
        message : "Invoice link created",
        data : result,
    });
});

// ---- Admin: monitor and manage payments ----

const getAllPayments = catchAsync(async (req : Request, res : Response) => {
    const result = await PaymentAdminService.getAllPayments(req.query as IAdminPaymentQuery);
    sendResponse(res, { httpStatusCode : status.OK, success : true, message : "Payments retrieved", data : result.data, meta : result.meta });
});

const getPaymentSummary = catchAsync(async (_req : Request, res : Response) => {
    const result = await PaymentAdminService.getPaymentSummary();
    sendResponse(res, { httpStatusCode : status.OK, success : true, message : "Payment summary retrieved", data : result });
});

const getPaymentById = catchAsync(async (req : Request, res : Response) => {
    const result = await PaymentAdminService.getPaymentById(req.params.id as string);
    sendResponse(res, { httpStatusCode : status.OK, success : true, message : "Payment retrieved", data : result });
});

const syncWithStripe = catchAsync(async (req : Request, res : Response) => {
    const result = await PaymentAdminService.syncWithStripe(req.params.id as string);
    sendResponse(res, { httpStatusCode : status.OK, success : true, message : result.message, data : result.payment });
});

const recordCashPayment = catchAsync(async (req : Request, res : Response) => {
    const result = await PaymentAdminService.recordCashPayment(req.params.id as string, req.user, req.body?.note);
    sendResponse(res, {
        httpStatusCode : status.OK,
        success : true,
        message : result.invoiceSent ? "Cash payment recorded and invoice emailed" : "Cash payment recorded, but the invoice email failed",
        data : result.payment,
    });
});

const refundPayment = catchAsync(async (req : Request, res : Response) => {
    const result = await PaymentAdminService.refundPayment(req.params.id as string, req.user, req.body ?? {});
    sendResponse(res, {
        httpStatusCode : status.OK,
        success : true,
        message : result.appointmentCancelled ? "Payment refunded and appointment cancelled" : "Payment refunded",
        data : result.payment,
    });
});

const resendInvoice = catchAsync(async (req : Request, res : Response) => {
    await PaymentAdminService.resendInvoice(req.params.id as string);
    sendResponse(res, { httpStatusCode : status.OK, success : true, message : "Invoice emailed to the patient", data : null });
});

export const PaymentController = {
    getAllPayments,
    getPaymentSummary,
    getPaymentById,
    syncWithStripe,
    recordCashPayment,
    refundPayment,
    resendInvoice,
    getInvoiceViewUrl,
    handleStripeWebhookEvent,
    verifyCheckoutSession
}