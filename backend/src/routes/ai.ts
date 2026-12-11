import type express from "express";
import { z } from "zod";
import {
  loadAiSessionMessages,
  runAiAgentLoop,
  testOpenAiConnection,
  type AgentStreamEvent,
} from "../ai/agentLoop";

const aiConfigSchema = z.object({
  baseUrl: z
    .string()
    .trim()
    .min(1, "Base URL is required")
    .refine(
      (val) => /^https?:\/\//i.test(val),
      "Base URL must start with http:// or https://",
    ),
  apiKey: z.string().optional().default(""),
  model: z.string().trim().min(1, "Model name is required"),
  thinking: z.boolean().optional().default(false),
});

const aiChatRequestSchema = z.object({
  config: aiConfigSchema,
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1),
      }),
    )
    .min(1, "At least one message is required")
    .max(40),
  canvasElements: z.array(z.unknown()).max(2000).optional().default([]),
  selectedElementIds: z.array(z.string()).max(500).optional().default([]),
  drawingName: z.string().max(120).optional(),
  sessionId: z.string().max(80).optional(),
  attachments: z
    .array(
      z.object({
        dataUrl: z
          .string()
          .max(4_500_000)
          .refine(
            (v) => /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(v),
            "Invalid image attachment dataUrl",
          ),
        name: z.string().max(200).optional(),
      }),
    )
    .max(3)
    .optional()
    .default([]),
});

const aiTestRequestSchema = z.object({
  config: aiConfigSchema,
});

const aiSnapshotBodySchema = z.object({
  dataUrl: z
    .string()
    .max(4_000_000)
    .refine(
      (v) => v === "" || /^data:image\/(png|jpeg|webp);base64,/i.test(v),
      "Invalid image dataUrl",
    ),
});

interface PendingSnapshot {
  userId: string;
  resolve: (dataUrl: string | null) => void;
  timer: NodeJS.Timeout;
}

const pendingSnapshots = new Map<string, PendingSnapshot>();

type RegisterAiRoutesDeps = {
  requireAuth: express.RequestHandler;
  asyncHandler: (
    fn: (
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => Promise<unknown>,
  ) => express.RequestHandler;
};

const getRequestUserId = (req: express.Request): string => {
  const user = (req as express.Request & { user?: { id?: string } }).user;
  return user?.id || "anonymous";
};

export const registerAiRoutes = (
  app: express.Express,
  { requireAuth, asyncHandler }: RegisterAiRoutesDeps,
) => {
  app.get(
    "/ai/sessions/:sessionId",
    requireAuth,
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.sessionId || "");
      const data = loadAiSessionMessages(sessionId);
      return res.json(data);
    }),
  );

  app.post(
    "/ai/test-connection",
    requireAuth,
    asyncHandler(async (req, res) => {
      const parsed = aiTestRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || "Invalid AI configuration",
        });
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 20_000);
      res.on("close", () => {
        if (!res.writableEnded) controller.abort();
      });

      try {
        const result = await testOpenAiConnection(
          parsed.data.config,
          controller.signal,
        );
        return res.json(result);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Connection test failed";
        return res.status(502).json({ error: message });
      } finally {
        clearTimeout(timeout);
      }
    }),
  );

  app.post(
    "/ai/snapshot/:requestId",
    requireAuth,
    asyncHandler(async (req, res) => {
      const requestId = String(req.params.requestId || "");
      const pending = pendingSnapshots.get(requestId);
      if (!pending) {
        return res.status(404).json({ error: "Snapshot request not found or expired" });
      }

      const userId = getRequestUserId(req);
      if (pending.userId !== userId) {
        return res.status(403).json({ error: "Forbidden" });
      }

      const parsed = aiSnapshotBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Invalid snapshot payload" });
      }

      clearTimeout(pending.timer);
      pendingSnapshots.delete(requestId);
      pending.resolve(parsed.data.dataUrl || null);
      return res.json({ ok: true });
    }),
  );

  app.post(
    "/ai/chat",
    requireAuth,
    asyncHandler(async (req, res) => {
      const parsed = aiChatRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || "Invalid request payload",
        });
      }

      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();

      const controller = new AbortController();
      const userId = getRequestUserId(req);
      const activeSnapshotIds = new Set<string>();

      const cleanupSnapshots = () => {
        for (const sid of activeSnapshotIds) {
          const entry = pendingSnapshots.get(sid);
          if (entry) {
            clearTimeout(entry.timer);
            pendingSnapshots.delete(sid);
            entry.resolve(null);
          }
        }
        activeSnapshotIds.clear();
      };

      res.on("close", () => {
        if (!res.writableEnded) {
          controller.abort();
          cleanupSnapshots();
        }
      });

      const sendEvent = (event: AgentStreamEvent) => {
        if (res.writableEnded || controller.signal.aborted) return;
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      };

      const requestSnapshot = (requestId: string): Promise<string | null> =>
        new Promise((resolve) => {
          if (controller.signal.aborted) {
            resolve(null);
            return;
          }
          const timer = setTimeout(() => {
            pendingSnapshots.delete(requestId);
            activeSnapshotIds.delete(requestId);
            resolve(null);
          }, 12_000);

          activeSnapshotIds.add(requestId);
          pendingSnapshots.set(requestId, {
            userId,
            timer,
            resolve: (val) => {
              activeSnapshotIds.delete(requestId);
              resolve(val);
            },
          });
        });

      try {
        await runAiAgentLoop({
          config: parsed.data.config,
          history: parsed.data.messages,
          canvasElements: parsed.data.canvasElements,
          selectedElementIds: parsed.data.selectedElementIds,
          drawingName: parsed.data.drawingName,
          sessionId: parsed.data.sessionId,
          attachments: parsed.data.attachments,
          requestSnapshot,
          emit: sendEvent,
          signal: controller.signal,
        });
      } catch (error) {
        if (!controller.signal.aborted) {
          const message =
            error instanceof Error ? error.message : "AI Agent execution failed";
          sendEvent({ type: "error", message });
        }
      } finally {
        cleanupSnapshots();
        if (!res.writableEnded) {
          res.end();
        }
      }
    }),
  );
};
