import { NextFunction, Request, Response } from "express";
import status from "http-status";
import { catchAsync } from "../../shared/catchAsync";
import { sendResponse } from "../../shared/sendResponse";
import { QueueService } from "./queue.service";

const getQueue = catchAsync(async (req: Request, res: Response) => {
    const result = await QueueService.getSnapshot(String(req.params.doctorId));
    sendResponse(res, {
        httpStatusCode: status.OK,
        success: true,
        message: "Live queue",
        data: result,
    });
});

/** Seconds a stream stays open before the browser reconnects (EventSource does this by itself). */
const MAX_STREAM_SECONDS = 15 * 60;

/**
 * GET /queue/:doctorId/stream — Server-Sent Events. Sends a "queue" event with the full snapshot
 * on connect and on every change, plus a comment every 25 s so proxies keep the connection open.
 */
const streamQueue = async (req: Request, res: Response, next: NextFunction) => {
    let unsubscribe: (() => void) | undefined;
    let closed = false;

    const send = (snapshot: unknown) => {
        if (!closed) res.write(`event: queue\ndata: ${JSON.stringify(snapshot)}\n\n`);
    };

    try {
        // Unknown or deleted doctor: answer 404 before the stream starts, so EventSource stops
        // retrying instead of reconnecting forever.
        await QueueService.getSnapshot(String(req.params.doctorId));

        res.status(status.OK).set({
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            // Stop proxies such as nginx from buffering the stream.
            "X-Accel-Buffering": "no",
        });
        res.flushHeaders();
        // Tell the browser to wait 3 s before reconnecting after a drop.
        res.write("retry: 3000\n\n");

        unsubscribe = await QueueService.subscribe(String(req.params.doctorId), send);
    } catch (error) {
        closed = true;
        if (!res.headersSent) return next(error);
        res.write(`event: error\ndata: ${JSON.stringify({ message: (error as Error).message })}\n\n`);
        return res.end();
    }

    const heartbeat = setInterval(() => !closed && res.write(": keep-alive\n\n"), 25_000);
    const expiry = setTimeout(() => res.end(), MAX_STREAM_SECONDS * 1000);

    const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        clearTimeout(expiry);
        unsubscribe?.();
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
};

export const QueueController = { getQueue, streamQueue };
