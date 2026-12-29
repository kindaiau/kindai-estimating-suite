import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { depositInvoices, estimates, projects, quoteTokens, type DepositRequest, type IssuedQuoteSnapshot } from "../../drizzle/schema";
import { agreedDepositPercent, depositAmounts } from "../../shared/deposit";
import { requireDatabase } from "../_core/errors";
import { protectedProcedure, router } from "../_core/trpc";
import { getDb } from "../db";
import { getValidXeroToken, XeroApiError, xeroRequest } from "./xero";

// Longer than every Xero call in one attempt combined, so a live attempt is
// never mistaken for one that crashed.
const ATTEMPT_LEASE_MS = 120_000;
const XERO_TIMEOUT_MS = 15_000;

// MariaDB returns JSON columns as strings; MySQL returns objects.
const parseJson = <T>(value: T | string): T => (typeof value === "string" ? JSON.parse(value) as T : value);
const invoiceUrl = (id: string) => `https://go.xero.com/AccountsReceivable/View.aspx?InvoiceID=${id}`;
// Xero rejects angle brackets and repeated spaces; quotes would break its filter syntax.
const xeroName = (name: string) => name.replace(/[<>"\\]/g, "").replace(/\s+/g, " ").trim();

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}, "Enter a valid due date");

type XeroCall = (path: string, init?: RequestInit) => Promise<any>;

async function findDeposit(xero: XeroCall, reference: string) {
  const query = new URLSearchParams({ where: `Reference="${reference}"` });
  const result = await xero(`/Invoices?${query}`);
  return (result.Invoices ?? []).find((invoice: any) => invoice.Reference === reference && !["VOIDED", "DELETED"].includes(invoice.Status));
}

async function findOrCreateContact(xero: XeroCall, name: string, email: string | null): Promise<string> {
  const query = new URLSearchParams({ where: `Name="${name}"` });
  const [existing] = (await xero(`/Contacts?${query}`)).Contacts ?? [];
  if (existing) {
    if (email && existing.EmailAddress && existing.EmailAddress.toLowerCase() !== email.toLowerCase()) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Xero already has a customer called ${name} with a different email. Change the name or email so the invoice goes to the right person.`,
      });
    }
    return existing.ContactID;
  }
  const created = await xero("/Contacts", {
    method: "POST",
    body: JSON.stringify({ Contacts: [{ Name: name, ...(email ? { EmailAddress: email } : {}) }] }),
  });
  return created.Contacts[0].ContactID;
}

export const depositsRouter = router({
  // Sent quotes, newest first, with the deposit state of each accepted one.
  listQuotes: protectedProcedure.query(async ({ ctx }) => {
    const db = requireDatabase(await getDb());
    const rows = await db
      .select({ quote: quoteTokens, deposit: depositInvoices, projectClient: projects.clientName, projectEmail: projects.clientEmail })
      .from(quoteTokens)
      .leftJoin(depositInvoices, eq(depositInvoices.quoteTokenId, quoteTokens.id))
      .leftJoin(estimates, and(eq(estimates.id, quoteTokens.estimateId), eq(estimates.userId, ctx.user.id)))
      .leftJoin(projects, and(eq(projects.id, estimates.projectId), eq(projects.userId, ctx.user.id)))
      .where(and(eq(quoteTokens.userId, ctx.user.id), ne(quoteTokens.status, "expired")))
      .orderBy(desc(quoteTokens.id))
      .limit(200);

    return rows.flatMap(({ quote, deposit, projectClient, projectEmail }) => {
      if (!quote.snapshot) return [];
      const { estimate } = parseJson<IssuedQuoteSnapshot>(quote.snapshot);
      const lapsed = (quote.status === "pending" || quote.status === "viewed") && quote.expiresAt && quote.expiresAt < new Date();
      const request = deposit ? parseJson<DepositRequest>(deposit.request) : null;
      return [{
        id: quote.id,
        estimateId: quote.estimateId,
        title: estimate.title,
        quoteNumber: estimate.quoteNumber ?? null,
        total: estimate.total,
        status: lapsed ? "expired" as const : quote.status,
        // "Client" is only the placeholder used when no name was entered.
        customerName: (quote.clientName !== "Client" && quote.clientName) || projectClient || quote.clientSignature || "",
        customerEmail: quote.clientEmail || projectEmail || "",
        signature: quote.clientSignature,
        notes: quote.clientNotes,
        sentAt: quote.sentAt,
        respondedAt: quote.respondedAt,
        agreedPercent: agreedDepositPercent(estimate.quoteTerms),
        deposit: deposit && request ? {
          status: deposit.status,
          request,
          invoiceNumber: deposit.xeroInvoiceNumber,
          url: deposit.xeroInvoiceId ? invoiceUrl(deposit.xeroInvoiceId) : null,
        } : null,
      }];
    });
  }),

  // Runs only when the contractor approves. Creates a DRAFT in their own Xero;
  // nothing is sent to the customer.
  approve: protectedProcedure.input(z.object({
    quoteTokenId: z.number().int().positive(),
    percent: z.number().positive().max(100).multipleOf(0.01),
    dueDate: isoDate,
    customerName: z.string().max(255).transform(xeroName).pipe(z.string().min(1, "Enter the customer's name")),
    customerEmail: z.string().trim().email().max(255).optional().or(z.literal("")),
  })).mutation(async ({ ctx, input }) => {
    const db = requireDatabase(await getDb());
    const owned = and(eq(quoteTokens.id, input.quoteTokenId), eq(quoteTokens.userId, ctx.user.id));
    const [found] = await db.select({ estimateId: quoteTokens.estimateId }).from(quoteTokens).where(owned);
    if (!found) throw new TRPCError({ code: "NOT_FOUND", message: "Quote not found" });

    // Resolve the connection first so a disconnected Xero leaves no attempt behind.
    const { token, tenantId } = await getValidXeroToken(db, ctx.user.id).catch((error: Error) => {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: error.message });
    });

    const claim = await db.transaction(async tx => {
      // Serializes approvals across every issued version of this estimate.
      await tx.select({ id: estimates.id }).from(estimates).where(eq(estimates.id, found.estimateId)).for("update");
      const [quote] = await tx.select().from(quoteTokens).where(owned).for("update");
      if (quote.status !== "accepted" || !quote.snapshot) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The customer has not accepted this quote yet" });
      }
      const attempts = await tx.select().from(depositInvoices)
        .where(and(eq(depositInvoices.estimateId, quote.estimateId), eq(depositInvoices.userId, ctx.user.id)));
      const existing = attempts.find(row => row.quoteTokenId === quote.id);
      if (attempts.some(row => row.quoteTokenId !== quote.id && row.status !== "failed")) {
        throw new TRPCError({ code: "CONFLICT", message: "A deposit invoice already exists for an earlier version of this quote. Change that invoice in Xero instead." });
      }
      if (existing?.status === "sent") return { done: existing };
      if (existing?.status === "sending" && existing.attemptedAt.getTime() > Date.now() - ATTEMPT_LEASE_MS) {
        throw new TRPCError({ code: "CONFLICT", message: "This deposit is already being sent to Xero. Check again in a couple of minutes." });
      }

      const attemptedAt = new Date();
      if (existing && existing.status !== "failed") {
        // Xero may already hold this invoice, so repeat exactly the same request.
        await tx.update(depositInvoices).set({ status: "sending", attemptedAt }).where(eq(depositInvoices.quoteTokenId, quote.id));
        return { request: parseJson<DepositRequest>(existing.request), key: existing.idempotencyKey, retry: true, unconfirmed: true };
      }

      const { estimate } = parseJson<IssuedQuoteSnapshot>(quote.snapshot);
      const agreed = agreedDepositPercent(estimate.quoteTerms);
      if (agreed !== null && input.percent > agreed) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `The customer agreed to a ${agreed}% deposit. You can ask for less, but not more.` });
      }
      const amounts = depositAmounts(estimate.total, input.percent);
      if (Number(amounts.total) <= 0) throw new TRPCError({ code: "BAD_REQUEST", message: "The deposit must be more than $0" });
      const label = estimate.quoteNumber || `KAI-${quote.estimateId}`;
      const request: DepositRequest = {
        percent: input.percent,
        ...amounts,
        dueDate: input.dueDate,
        customerName: input.customerName,
        customerEmail: input.customerEmail || null,
        reference: `${label.replace(/["\\]/g, "")} deposit ${quote.id}`,
        description: `Deposit (${input.percent}%) for quote ${label}: ${estimate.title}`,
      };
      const row = { status: "sending" as const, request, idempotencyKey: `kindai-deposit-${randomUUID()}`, attemptedAt };
      await tx.insert(depositInvoices)
        .values({ ...row, quoteTokenId: quote.id, estimateId: quote.estimateId, userId: ctx.user.id })
        .onDuplicateKeyUpdate({ set: row });
      return { request, key: row.idempotencyKey, retry: Boolean(existing), unconfirmed: false };
    });

    if ("done" in claim && claim.done) {
      return { invoiceNumber: claim.done.xeroInvoiceNumber, url: invoiceUrl(claim.done.xeroInvoiceId!) };
    }
    const { request, key, retry, unconfirmed } = claim;
    const thisDeposit = eq(depositInvoices.quoteTokenId, input.quoteTokenId);
    const xero: XeroCall = (path, init) => xeroRequest(token, tenantId, path, { ...init, signal: AbortSignal.timeout(XERO_TIMEOUT_MS) });

    let posted = false;
    try {
      // Xero forgets idempotency keys after six minutes, so look before retrying.
      let invoice = retry ? await findDeposit(xero, request.reference) : undefined;
      if (!invoice) {
        const contactId = await findOrCreateContact(xero, request.customerName, request.customerEmail);
        const body = JSON.stringify({ Invoices: [{
          Type: "ACCREC",
          Status: "DRAFT",
          Contact: { ContactID: contactId },
          DueDate: request.dueDate,
          Reference: request.reference,
          LineAmountTypes: "Inclusive",
          LineItems: [{ Description: request.description, Quantity: 1, UnitAmount: request.total, AccountCode: "200", TaxType: "OUTPUT" }],
        }] });
        posted = true;
        const result = await xero("/Invoices", { method: "POST", headers: { "Idempotency-Key": key }, body });
        invoice = result.Invoices[0];
      }
      await db.update(depositInvoices)
        .set({ status: "sent", xeroInvoiceId: invoice.InvoiceID, xeroInvoiceNumber: invoice.InvoiceNumber || null })
        .where(thisDeposit);
      return { invoiceNumber: (invoice.InvoiceNumber || null) as string | null, url: invoiceUrl(invoice.InvoiceID) };
    } catch (error) {
      // A 4xx reply to the invoice request proves it was refused. Any other
      // failure after that request started leaves the outcome unknown.
      const refused = posted ? error instanceof XeroApiError && error.status < 500 : !unconfirmed;
      await db.update(depositInvoices).set({ status: refused ? "failed" : "unconfirmed" })
        .where(and(thisDeposit, ne(depositInvoices.status, "sent")));
      if (error instanceof TRPCError) throw error;
      console.error("[Deposits] Xero draft failed:", error instanceof Error ? error.message : error);
      throw new TRPCError({
        code: "BAD_GATEWAY",
        message: refused
          ? "Xero did not create the invoice. Check your Xero connection and the customer details, then try again."
          : "We couldn't confirm whether Xero created the draft. Wait a few minutes, then tap Check again. We'll look for it first so you don't get two.",
      });
    }
  }),
});
