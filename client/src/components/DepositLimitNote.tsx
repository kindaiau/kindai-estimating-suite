import { AlertTriangle } from "lucide-react";

export default function DepositLimitNote() {
  return (
    <p className="flex gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span>
        <strong>Home building work?</strong> Many states cap the deposit, often at 5% to 10%. Check your state's limit first.
      </span>
    </p>
  );
}
