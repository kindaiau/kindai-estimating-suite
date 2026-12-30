import { useState } from "react";
import { Link } from "wouter";
import { CheckCircle2, ExternalLink, Loader2 } from "lucide-react";
import { toast } from "sonner";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";
import { depositAmounts } from "@shared/deposit";
import AppLayout from "@/components/AppLayout";
import DepositLimitNote from "@/components/DepositLimitNote";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { trpc } from "@/lib/trpc";

type Quote = inferRouterOutputs<AppRouter>["deposits"]["listQuotes"][number];

const STATUS: Record<Quote["status"], { label: string; className: string }> = {
  accepted: { label: "Accepted", className: "bg-green-100 text-green-800" },
  declined: { label: "Declined", className: "bg-zinc-200 text-zinc-800" },
  viewed: { label: "Opened by customer", className: "bg-blue-100 text-blue-800" },
  pending: { label: "Waiting to be opened", className: "bg-amber-100 text-amber-900" },
  expired: { label: "Expired", className: "bg-zinc-200 text-zinc-800" },
};
const money = (value: string) => `$${Number(value).toLocaleString("en-AU", { minimumFractionDigits: 2 })}`;
const day = (value: Date | string | null) => value ? new Date(value).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "";
const inDays = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, "0")).join("-");
};

function DepositDialog({ quote, onClose }: { quote: Quote; onClose: () => void }) {
  const utils = trpc.useUtils();
  const [percent, setPercent] = useState(String(quote.agreedPercent ?? ""));
  const [dueDate, setDueDate] = useState(() => inDays(7));
  const [customerName, setCustomerName] = useState(quote.customerName);
  const [customerEmail, setCustomerEmail] = useState(quote.customerEmail);
  const max = quote.agreedPercent ?? 100;
  const value = Number(percent);
  const valid = percent.trim() !== "" && value > 0 && value <= max && /^\d+(\.\d{1,2})?$/.test(percent.trim());
  const amounts = valid ? depositAmounts(quote.total, value) : null;

  const approve = trpc.deposits.approve.useMutation({
    onSuccess: () => { toast.success("Draft deposit invoice created in Xero"); onClose(); },
    onSettled: () => utils.deposits.listQuotes.invalidate(),
  });

  return (
    <Dialog open onOpenChange={open => { if (!open && !approve.isPending) onClose(); }}>
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
        <form
          className="space-y-4"
          onSubmit={event => {
            event.preventDefault();
            if (valid) approve.mutate({ quoteTokenId: quote.id, percent: value, dueDate, customerName, customerEmail });
          }}
        >
          <DialogHeader>
            <DialogTitle>Check the deposit</DialogTitle>
            <DialogDescription>
              This creates a draft in your Xero. Your customer won't get anything until you send it from Xero.
            </DialogDescription>
          </DialogHeader>
          <div>
            <Label htmlFor="deposit-percent">Deposit (%)</Label>
            <Input id="deposit-percent" inputMode="decimal" value={percent} required aria-describedby="deposit-help"
              aria-invalid={!valid} onChange={e => setPercent(e.target.value)} className="mt-1.5 h-12 text-lg" />
            <p id="deposit-help" className="mt-1.5 text-sm text-muted-foreground">
              {quote.agreedPercent !== null
                ? `Your customer agreed to ${quote.agreedPercent}%. You can ask for less, but not more.`
                : "Your quote terms didn't state one clear deposit. Agree the amount with your customer first."}
            </p>
          </div>
          {(!valid || value > 5) && <DepositLimitNote />}
          <div className="rounded-xl bg-muted p-4" aria-live="polite">
            <div className="text-sm text-muted-foreground">Deposit invoice</div>
            <div className="text-3xl font-bold">{amounts ? money(amounts.total) : "Enter a deposit"}</div>
            {amounts && <div className="text-sm text-muted-foreground">Includes {money(amounts.gst)} GST. Quote total {money(quote.total)}.</div>}
          </div>
          <div>
            <Label htmlFor="deposit-name">Customer name in Xero</Label>
            <Input id="deposit-name" value={customerName} required maxLength={255} onChange={e => setCustomerName(e.target.value)} className="mt-1.5 h-12" />
          </div>
          <div>
            <Label htmlFor="deposit-email">Customer email (optional)</Label>
            <Input id="deposit-email" type="email" value={customerEmail} onChange={e => setCustomerEmail(e.target.value)} className="mt-1.5 h-12" />
          </div>
          <div>
            <Label htmlFor="deposit-due">Due date</Label>
            <Input id="deposit-due" type="date" value={dueDate} required onChange={e => setDueDate(e.target.value)} className="mt-1.5 h-12" />
          </div>
          {approve.error && <p role="alert" className="rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-900">{approve.error.message}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" disabled={approve.isPending} onClick={onClose}>Not yet</Button>
            <Button type="submit" size="lg" disabled={!valid || approve.isPending}>
              {approve.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {approve.isPending ? "Creating draft..." : "Approve and create draft"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DepositStep({ quote, connected, onReview }: { quote: Quote; connected: boolean; onReview: () => void }) {
  const utils = trpc.useUtils();
  const check = trpc.deposits.approve.useMutation({
    onSuccess: () => toast.success("Your draft deposit invoice is in Xero"),
    onError: error => toast.error(error.message),
    onSettled: () => utils.deposits.listQuotes.invalidate(),
  });
  const { deposit } = quote;

  if (deposit?.status === "sent") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex items-center gap-2 font-medium text-green-800">
          <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
          Draft {deposit.invoiceNumber ?? "invoice"} created for {money(deposit.request.total)}
        </p>
        <Button asChild size="lg" variant="outline">
          <a href={deposit.url!} target="_blank" rel="noreferrer">Open in Xero <ExternalLink className="ml-2 h-4 w-4" aria-hidden="true" /></a>
        </Button>
      </div>
    );
  }
  if (!connected) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p>Connect your Xero to create the deposit invoice.</p>
        <Button asChild size="lg"><Link href="/settings">Connect Xero</Link></Button>
      </div>
    );
  }
  if (deposit?.status === "unconfirmed" || deposit?.status === "sending") {
    const { request } = deposit;
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-md">We're not sure if Xero saved the {money(request.total)} draft. Checking again won't create a second one.</p>
        <Button
          size="lg"
          disabled={check.isPending}
          onClick={() => check.mutate({
            quoteTokenId: quote.id, percent: request.percent, dueDate: request.dueDate,
            customerName: request.customerName, customerEmail: request.customerEmail ?? "",
          })}
        >
          {check.isPending ? "Checking..." : "Check again"}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p>
        {deposit?.status === "failed"
          ? "Xero didn't create the last draft. Check the details and try again."
          : "Next step: get the deposit."}
      </p>
      <Button size="lg" onClick={onReview}>Review deposit</Button>
    </div>
  );
}

export default function SentQuotes() {
  const quotes = trpc.deposits.listQuotes.useQuery();
  const xero = trpc.xero.getStatus.useQuery();
  const [reviewing, setReviewing] = useState<Quote | null>(null);
  const needsDeposit = (quote: Quote) => quote.status === "accepted" && quote.deposit?.status !== "sent";
  const sorted = [...(quotes.data ?? [])].sort((a, b) => Number(needsDeposit(b)) - Number(needsDeposit(a)));

  return (
    <AppLayout title="Sent Quotes">
      <div className="mx-auto max-w-3xl space-y-5 p-4 sm:p-6">
        <div>
          <h1 className="text-2xl font-bold">Sent quotes</h1>
          <p className="mt-1 text-muted-foreground">See who said yes, then get the deposit moving.</p>
        </div>
        {(quotes.isLoading || xero.isLoading) && <p role="status" className="text-muted-foreground">Loading your quotes...</p>}
        {quotes.error && (
          <Card><CardContent className="space-y-3" role="alert">
            <p>We couldn't load your quotes.</p>
            <Button variant="outline" onClick={() => quotes.refetch()}>Try again</Button>
          </CardContent></Card>
        )}
        {quotes.data?.length === 0 && (
          <Card><CardContent className="space-y-3">
            <p>No sent quotes yet. Open an estimate and choose Send to Client.</p>
            <Button asChild><Link href="/projects">Go to projects</Link></Button>
          </CardContent></Card>
        )}
        {!xero.isLoading && sorted.map(quote => (
          <Card key={quote.id}>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-lg font-semibold"><Link href={`/estimates/${quote.estimateId}`} className="hover:underline">{quote.title}</Link></h2>
                  <p className="text-sm text-muted-foreground">
                    {[quote.customerName, quote.quoteNumber, `Sent ${day(quote.sentAt)}`].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <div className="sm:text-right">
                  <div className="text-lg font-bold">{money(quote.total)}</div>
                  <Badge className={STATUS[quote.status].className}>{STATUS[quote.status].label}</Badge>
                </div>
              </div>
              {quote.status === "accepted" && <p className="text-sm">Accepted by <strong>{quote.signature}</strong> on {day(quote.respondedAt)}</p>}
              {quote.notes && <p className="whitespace-pre-wrap rounded-xl bg-muted p-3 text-sm"><strong>Customer note:</strong> {quote.notes}</p>}
              {quote.status === "accepted" && (
                <div className="border-t pt-4">
                  <DepositStep quote={quote} connected={Boolean(xero.data?.connected)} onReview={() => setReviewing(quote)} />
                </div>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
      {reviewing && <DepositDialog quote={reviewing} onClose={() => setReviewing(null)} />}
    </AppLayout>
  );
}
