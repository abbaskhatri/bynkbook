"use client";

import { useEffect, useState } from "react";
import { FileText } from "lucide-react";
import { AppDialog, DialogNotice } from "@/components/primitives/AppDialog";
import { Button } from "@/components/ui/button";
import { getCheckCopy, type CheckCopy } from "@/lib/api/checks";
import { formatUsd } from "@/lib/money";

type Props = { businessId: string; checkId: string; label: string };

export function CheckCopyButton({ businessId, checkId, label }: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <Button type="button" variant="outline" size="sm" className="shrink-0 gap-1 px-2"
      aria-label={"View check PDF for " + label} title="View check PDF"
      onClick={event => { event.stopPropagation(); setOpen(true); }}>
      <FileText className="h-3.5 w-3.5" aria-hidden="true" /> PDF
    </Button>
    {open && <CopyDialog key={businessId + ":" + checkId} businessId={businessId}
      checkId={checkId} close={() => setOpen(false)} />}
  </>;
}

function CopyDialog({ businessId, checkId, close }: Omit<Props, "label"> & { close: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [copy, setCopy] = useState<(Omit<CheckCopy, "pdf_base64"> & { url: string }) | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    getCheckCopy(businessId, checkId, controller.signal).then(({ pdf_base64, ...record }) => {
      if (controller.signal.aborted) return;
      const binary = atob(pdf_base64);
      if (!binary.startsWith("%PDF-")) throw new Error("Invalid PDF");
      const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
      url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      setCopy({ ...record, url });
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [businessId, checkId, attempt]);

  return <AppDialog open title={copy ? "Check #" + copy.check_number : "Check copy"}
    description="For verification only. Opening a copy does not record another payment or print."
    size="sm" onClose={close}>
    {failed ? <div role="alert" className="space-y-3">
      <p>Could not load this PDF. Check your access and try again.</p>
      <Button variant="outline" onClick={() => { setFailed(false); setAttempt(n => n+1); }}>Retry</Button>
    </div> : !copy ? <p role="status">Loading check copy...</p> :
    <div className="space-y-4 text-sm">
      <div className="rounded-lg border border-bb-border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span>{copy.issued_date}</span>
          <strong className={copy.status === "VOIDED" ? "text-bb-status-danger-fg" : ""}>{copy.status}</strong>
        </div>
        <div className="mt-3 flex flex-wrap justify-between gap-2 text-base font-semibold">
          <span className="break-all">{copy.payee}</span><span>{formatUsd(BigInt(copy.amount_cents))}</span>
        </div>
      </div>
      {copy.status === "VOIDED" && <DialogNotice tone="warning">This check was voided. The original payment is no longer active.</DialogNotice>}
      {copy.saved_at ? <p>Saved at confirmation on {new Date(copy.saved_at).toLocaleString()}. The PDF shows the original issue details. Current status is shown above.</p>
        : <DialogNotice tone="warning">Reconstructed from an older check record. The business or account name may have changed since printing.</DialogNotice>}
      <div className="flex flex-wrap gap-3">
        <Button asChild><a href={copy.url} target="_blank" rel="noopener noreferrer">Open PDF</a></Button>
        <Button variant="outline" asChild><a href={copy.url}
          download={"Check-" + copy.check_number + "-" + copy.issued_date + (copy.saved_at ? "-copy" : "-reconstructed") + ".pdf"}>Download PDF</a></Button>
      </div>
    </div>}
  </AppDialog>;
}
