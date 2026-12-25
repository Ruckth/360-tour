import { Fragment } from "react";
import { Button } from "@/components/ui/button";

/** "Not done yet: …", each name opening its form; only the count for who can't see which. */
export default function NotDone({ forms, count, onOpen }: {
  forms: readonly { key: string; name: string }[]; count: number;
  /** Absent for someone who can't fill them in: the names are words only. */
  onOpen?: (formKey: string) => void;
}) {
  if (!forms.length) return <>{`Not done yet: ${count === 1 ? "1 form" : `${count} forms`}.`}</>;
  return (
    <>
      Not done yet:{" "}
      {forms.map((form, index) => (
        <Fragment key={form.key}>
          {index ? ", " : null}
          {onOpen ? <Button type="button" variant="link" className="h-auto min-h-11 min-w-11 p-0 pointer-coarse:min-h-11 pointer-coarse:min-w-11 font-semibold whitespace-normal text-current underline" onClick={() => onOpen(form.key)}>{form.name}</Button> : form.name}
        </Fragment>
      ))}
      .
    </>
  );
}
