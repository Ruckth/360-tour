import { Callout } from "../MarketingBits";

/** Something on the affiliate pages is switched off: what, what to do, and the setting's name folded away (362). */
export function ProgrammeOff({ title, what, settings }: { title: string; what: string; settings: string }) {
  return (
    <Callout title={title}>
      {what} Ask the person who looks after your website.
      <details className="mt-1">
        <summary className="min-h-11 cursor-pointer content-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Technical details</summary>
        <code className="text-xs [overflow-wrap:anywhere]">{settings}</code>
      </details>
    </Callout>
  );
}
