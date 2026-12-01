"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Spinner } from "@/components/ui/spinner";

const documentName = { thaiId: "Thai national ID", passport: "Passport" };
const deviceName = { touch: "Touch", pointer: "Pointer" };

export function GuestDocumentPilotStats({ propertyId }: { propertyId: Id<"properties"> }) {
  const [open, setOpen] = useState(false);
  const rows = useQuery(api.settings.guestDocumentScanStats.recent, open ? { propertyId } : "skip");
  return (
    <details className="min-w-0 rounded-lg border bg-card p-4" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">Document scanner pilot metrics</summary>
      {open ? (
        <div className="mt-3 grid gap-3 text-sm">
          <p className="text-muted-foreground">Daily totals for the last 30 days, on the villa’s local clock. Applied scans were copied to the registration draft. The report contains counts only.</p>
          {rows === undefined ? <Spinner label="Loading scanner metrics" /> : rows.length === 0 ? (
            <p>No scans have been reported for this villa.</p>
          ) : (
            <ul className="grid gap-3">
              {rows.map(({ day, document, device, counts }) => (
                <li key={day + document + device} className="grid gap-2 rounded-md border p-3">
                  <h3 className="font-medium">{day} · {documentName[document]} · {deviceName[device]}</h3>
                  <p>{counts.attempts} attempts · {counts.applied} applied · {counts.timeout} timed out · {counts.unreadable} unreadable · {counts.retaken} retaken · {counts.cancelled} cancelled</p>
                  <p>Reading time · {counts.latency.under3s} under 3 s · {counts.latency.under10s} from 3 to under 10 s · {counts.latency.atLeast10s} at least 10 s</p>
                  <p>Fields corrected · {counts.corrections.legalName} legal name · {counts.corrections.documentNumber} document number · {counts.corrections.nationality} nationality · {counts.corrections.dateOfBirth} date of birth</p>
                  <p>Manual fallback · {counts.manualFallbacks} total · {counts.fallbackReasons.cameraUnavailable} camera unavailable · {counts.fallbackReasons.unreadable} unreadable · {counts.fallbackReasons.timeout} timeout · {counts.fallbackReasons.other} other</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </details>
  );
}
