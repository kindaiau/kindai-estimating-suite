import { agreedDepositPercent, depositAmounts } from "../shared/deposit";
import type { IssuedQuoteSnapshot } from "../drizzle/schema";
import { brandedCta, brandedEmailWrap, brandedH2, brandedInfoBox, brandedP } from "./emailBrand";
import { sendResendEmail } from "./resendEmail";
import { appOrigin } from "./xeroState";

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const money = (value: string) => `$${Number(value).toLocaleString("en-AU", { minimumFractionDigits: 2 })}`;

export type QuoteResponse = {
  to: string | null | undefined;
  action: "accepted" | "declined";
  customer: string;
  notes?: string;
  snapshot: IssuedQuoteSnapshot;
};

export function buildQuoteResponseEmail({ action, customer, notes, snapshot }: QuoteResponse, origin: string) {
  const { estimate } = snapshot;
  const percent = action === "accepted" ? agreedDepositPercent(estimate.quoteTerms) : null;
  const facts = [
    `Quote: ${estimate.quoteNumber ? `${estimate.quoteNumber} - ` : ""}${estimate.title}`,
    `Total: ${money(estimate.total)} inc. GST`,
    ...(notes ? [`Customer note: ${notes}`] : []),
  ];
  const next = action === "declined"
    ? "No action is needed. A quick call can tell you why, and sometimes wins the job back."
    : percent
      ? `The next step is the deposit. Your quote terms say ${percent}%, which is ${money(depositAmounts(estimate.total, percent).total)} inc. GST. Nothing is created until you approve it.`
      : "The next step is the deposit. Your quote terms don't state one amount, so choose it before you approve.";
  const url = `${origin}/quotes`;
  const button = action === "accepted" ? "Review deposit" : "View quote";
  const heading = `${customer} ${action} your quote`;
  return {
    subject: heading.replace(/\s+/g, " "),
    text: [heading, "", ...facts, "", next, "", `${button}: ${url}`].join("\n"),
    html: brandedEmailWrap({
      bodyHtml: brandedH2(escapeHtml(heading))
        + brandedInfoBox(facts.map(fact => brandedP(escapeHtml(fact))).join(""))
        + brandedP(escapeHtml(next))
        + brandedCta(button, escapeHtml(url)),
    }),
  };
}

/** Best effort: a mail outage must never undo or block the customer's response. */
export async function notifyQuoteResponse(response: QuoteResponse): Promise<boolean> {
  if (!response.to) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      sendResendEmail({ to: response.to, ...buildQuoteResponseEmail(response, appOrigin()) }),
      new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 8_000); }),
    ]);
  } catch (error) {
    console.error("[Quote response] Contractor email failed:", error instanceof Error ? error.message : error);
    return false;
  } finally {
    clearTimeout(timer);
  }
}
