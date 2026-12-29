import { useState } from "react";
import { agreedDepositPercent } from "@shared/deposit";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import DepositLimitNote from "./DepositLimitNote";

export default function QuoteTermsCard({ terms, saving, onSave }: {
  terms: string;
  saving: boolean;
  onSave: (terms: string) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const percent = agreedDepositPercent(draft ?? terms);

  return (
    <section className="space-y-3 rounded-2xl bg-gray-50 p-4" aria-label="Payment terms">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-bold">Payment terms</h3>
        {draft === null && <Button size="sm" variant="outline" onClick={() => setDraft(terms)}>Edit terms</Button>}
      </div>
      {draft === null ? (
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">
          {terms || "No terms yet. Add your deposit and payment terms before you send this quote."}
        </p>
      ) : (
        <>
          <label htmlFor="quote-terms" className="block text-sm font-medium">Your customer sees these terms and agrees to them</label>
          <Textarea id="quote-terms" value={draft} rows={5} onChange={e => setDraft(e.target.value)} className="bg-white" />
          <div className="flex gap-2">
            <Button
              disabled={saving}
              onClick={() => onSave(draft.trim()).then(() => setDraft(null), () => { /* The page shows the error; keep the draft. */ })}
            >
              {saving ? "Saving..." : "Save terms"}
            </Button>
            <Button variant="outline" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </>
      )}
      <p className="text-sm">
        {percent !== null
          ? <>Deposit in these terms: <strong>{percent}%</strong></>
          : "These terms don't state one clear deposit. For example, write: 10% deposit."}
      </p>
      {(percent ?? 0) > 5 && <DepositLimitNote />}
    </section>
  );
}
