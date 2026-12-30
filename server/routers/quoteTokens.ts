import { lockEstimate } from "../estimateEdits";
import { priceEstimate, savedPricingMatches } from "../estimatePricing";
import { appOrigin } from "../xeroState";
import { z } from "zod";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import { getDb } from "../db";
import { quoteTokens, estimates, lineItems, users, projects, quoteFollowups } from "../../drizzle/schema";
import { notifyQuoteResponse } from "../quoteResponseEmail";
import { eq, and, sql, desc, inArray } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import crypto from "crypto";
import { buildQuoteAssuranceReport, deriveAssuranceEstimate } from "../assurance";

function generateToken(): string {
  return crypto.randomBytes(48).toString("hex");
}

export function quoteIssueRequestKey(input: { estimateId: number; expectedVersion: number; clientName: string; clientEmail?: string; message?: string; expiryDays: number }) {
  return crypto.createHash('sha256').update(JSON.stringify([input.estimateId, input.expectedVersion, input.clientName, input.clientEmail || null, input.message || '', input.expiryDays])).digest('hex');
}

export function buildIssuedQuoteSnapshot(estimate: typeof estimates.$inferSelect, items: (typeof lineItems.$inferSelect)[], sender: typeof users.$inferSelect) {
  return structuredClone({
    estimate: { id: estimate.id, title: estimate.title, trade: estimate.trade, notes: estimate.notes, version: estimate.version,
      quoteTerms: estimate.quoteTerms, quoteNumber: estimate.quoteNumber, ...priceEstimate(items, estimate.margin) },
    items,
    sender: { name: sender.name, companyName: sender.companyName, abn: sender.abn, phone: sender.phone, email: sender.email, licenseNumber: sender.licenseNumber },
  });
}

export const quoteTokensRouter = router({
  // Send quote to client — creates a token and returns the public URL
  sendQuote: protectedProcedure.input(z.object({
    estimateId: z.number().int().positive(),
    expectedVersion: z.number().int().positive(),
    clientName: z.string().min(1).max(255),
    clientEmail: z.string().email().optional().or(z.literal("")),
    message: z.string().max(2000).optional(),
    expiryDays: z.number().int().min(1).max(90).default(30),
    origin: z.string().url(), // frontend origin for building the URL
  })).mutation(async ({ input, ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });

    return db.transaction(async db => {
    const estimate = await lockEstimate(db, ctx.user.id, input.estimateId, input.expectedVersion);
    const items = await db
      .select()
      .from(lineItems)
      .where(eq(lineItems.estimateId, input.estimateId));
    if (!savedPricingMatches(estimate, items)) throw new TRPCError({
      code: 'PRECONDITION_FAILED', message: 'Saved pricing needs Recalculate. Review the newly saved version before issuing this quote.',
    });
    const requestKey = quoteIssueRequestKey(input);
    const [previous] = await db.select().from(quoteTokens).where(and(
      eq(quoteTokens.estimateId, input.estimateId), eq(quoteTokens.userId, ctx.user.id),
      sql`${quoteTokens.status} IN ('pending', 'viewed')`
    )).orderBy(desc(quoteTokens.createdAt)).limit(1);
    if (previous && previous.expiresAt && previous.expiresAt > new Date()) {
      const snapshot = typeof previous.snapshot === 'string' ? JSON.parse(previous.snapshot) : previous.snapshot;
      if (snapshot?.issueRequestKey === requestKey) return { token: previous.token, quoteUrl: `${appOrigin(input.origin)}/quote/accept/${previous.token}`, expiresAt: previous.expiresAt, clientEmail: previous.clientEmail };
    }
    const snapshot = { ...buildIssuedQuoteSnapshot(estimate, items, ctx.user), issueRequestKey: requestKey };
    const assurance = buildQuoteAssuranceReport(deriveAssuranceEstimate(estimate, items), items);
    if (!assurance.canIssue) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Quote assurance blocked sending: ${assurance.issueBlocks[0]}`,
      });
    }

    const token = generateToken();
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + input.expiryDays);

    // Deactivate any existing pending tokens for this estimate
    await db
      .update(quoteTokens)
      .set({ status: "expired" })
      .where(and(
        eq(quoteTokens.estimateId, input.estimateId),
        eq(quoteTokens.userId, ctx.user.id),
        sql`${quoteTokens.status} IN ('pending', 'viewed')`
      ));

    // Create new token
    await db.insert(quoteTokens).values({
      estimateId: input.estimateId,
      userId: ctx.user.id,
      token,
      snapshot,
      clientName: input.clientName,
      clientEmail: input.clientEmail || null,
      message: input.message,
      expiresAt,
      sentAt: new Date(),
      status: "pending",
    });

    await db
      .update(estimates)
      .set({ status: "sent" })
      .where(and(eq(estimates.id, input.estimateId), eq(estimates.userId, ctx.user.id)));

    const quoteUrl = `${appOrigin(input.origin)}/quote/accept/${token}`;

    return {
      token,
      quoteUrl,
      expiresAt,
      clientEmail: input.clientEmail || null,
    };
    });
  }),

  // Get all sent quotes for the current user
  listSentQuotes: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    const tokens = await db
      .select({
        id: quoteTokens.id,
        token: quoteTokens.token,
        clientName: quoteTokens.clientName,
        clientEmail: quoteTokens.clientEmail,
        status: quoteTokens.status,
        expiresAt: quoteTokens.expiresAt,
        sentAt: quoteTokens.sentAt,
        viewedAt: quoteTokens.viewedAt,
        respondedAt: quoteTokens.respondedAt,
        estimateId: quoteTokens.estimateId,
        snapshot: quoteTokens.snapshot,
        estimateTitle: estimates.title,
        estimateTotal: estimates.total,
        estimateTrade: estimates.trade,
      })
      .from(quoteTokens)
      .leftJoin(estimates, eq(quoteTokens.estimateId, estimates.id))
      .where(eq(quoteTokens.userId, ctx.user.id))
      .orderBy(quoteTokens.createdAt);

    return tokens.map(({ snapshot: raw, ...token }) => {
      const snapshot = typeof raw === 'string' ? JSON.parse(raw) as NonNullable<typeof raw> : raw;
      return snapshot ? { ...token, estimateTitle: snapshot.estimate.title, estimateTotal: snapshot.estimate.total, estimateTrade: snapshot.estimate.trade } : token;
    });
  }),

  // Public: get quote by token (no auth required)
  getByToken: publicProcedure.input(z.object({
    token: z.string().min(1),
  })).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });

    const [qt] = await db
      .select()
      .from(quoteTokens)
      .where(eq(quoteTokens.token, input.token));

    if (!qt) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Quote not found" });
    }

    if (qt.status === "expired" || (qt.expiresAt && qt.expiresAt < new Date())) {
      throw new TRPCError({ code: "FORBIDDEN", message: "This quote link has expired" });
    }

    // Mark as viewed if first time
    if (qt.status === "pending") {
      await db
        .update(quoteTokens)
        .set({ status: "viewed", viewedAt: new Date() })
        .where(and(eq(quoteTokens.id, qt.id), eq(quoteTokens.status, "pending")));
    }

    if (!qt.snapshot) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'This legacy quote needs to be reissued by the contractor before it can be reviewed or accepted.' });
    const snapshot = typeof qt.snapshot === 'string' ? JSON.parse(qt.snapshot) as NonNullable<typeof qt.snapshot> : qt.snapshot;
    return { token: qt, ...snapshot };

  }),

  // Public: accept or decline a quote
  respond: publicProcedure.input(z.object({
    token: z.string().min(1),
    action: z.enum(["accepted", "declined"]),
    clientSignature: z.string().trim().max(255).optional(),
    clientNotes: z.string().max(1000).optional(),
  }).refine(input => input.action !== "accepted" || Boolean(input.clientSignature), { message: "Type your full name to accept this quote", path: ["clientSignature"] })).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });

    const response = await db.transaction(async db => {
    // Lock the estimate before the quote, in the same order as sendQuote.
    const [found] = await db.select({ estimateId: quoteTokens.estimateId }).from(quoteTokens).where(eq(quoteTokens.token, input.token));
    if (!found) throw new TRPCError({ code: "NOT_FOUND", message: "Quote not found" });
    const [estimate] = await db.select().from(estimates).where(eq(estimates.id, found.estimateId)).for("update");
    const [qt] = await db
      .select()
      .from(quoteTokens)
      .where(eq(quoteTokens.token, input.token)).for("update");

    if (!qt) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Quote not found" });
    }

    if (qt.status === "expired" || (qt.expiresAt && qt.expiresAt < new Date())) {
      throw new TRPCError({ code: "FORBIDDEN", message: "This quote link has expired" });
    }

    if (!qt.snapshot) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Ask the contractor to reissue this legacy quote." });

    if (qt.status === "accepted" || qt.status === "declined") {
      throw new TRPCError({ code: "BAD_REQUEST", message: "This quote has already been responded to" });
    }

    await db
      .update(quoteTokens)
      .set({
        status: input.action,
        respondedAt: new Date(),
        clientSignature: input.clientSignature,
        clientNotes: input.clientNotes,
      })
      .where(eq(quoteTokens.id, qt.id));

    if (estimate) {
      await db.update(estimates).set({
        status: input.action,
        ...(input.action === "accepted" ? { clientSignature: input.clientSignature, clientSignedAt: new Date() } : {}),
      }).where(eq(estimates.id, estimate.id));
      // Never move a job backwards. A decline leaves the project alone because
      // it can hold other live quotes.
      if (input.action === "accepted") {
        await db.update(projects).set({ status: "accepted" })
          .where(and(eq(projects.id, estimate.projectId), eq(projects.userId, estimate.userId), inArray(projects.status, ["draft", "quoted", "declined"])));
      }
    }
    // Do not keep chasing a customer who has already answered.
    await db.update(quoteFollowups).set({ status: "cancelled" })
      .where(and(eq(quoteFollowups.estimateId, qt.estimateId), eq(quoteFollowups.userId, qt.userId), eq(quoteFollowups.status, "scheduled")));

    const [owner] = await db.select({ email: users.email }).from(users).where(eq(users.id, qt.userId));
    const snapshot = typeof qt.snapshot === "string" ? JSON.parse(qt.snapshot) as NonNullable<typeof qt.snapshot> : qt.snapshot;
    return {
      to: owner?.email,
      action: input.action,
      customer: input.clientSignature || qt.clientName || "Your customer",
      notes: input.clientNotes,
      snapshot,
    };
    });
    const notified = await notifyQuoteResponse(response);
    return { success: true, status: input.action, notified };
  }),
});
