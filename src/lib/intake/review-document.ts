import type { DocumentKind, DocumentRead } from "./document-fields";

export type ReviewedDocument = {
  kind: DocumentKind;
  number: string;
  name: string;
  edits: Record<string, string>;
};
const normalizedNumber = (value: unknown) =>
  String(value ?? "")
    .replace(/[ -]/g, "")
    .toUpperCase();

/** Match the document before keeping input or reusing corrections from a retake. */
export function reconcileDocumentRead(
  kind: DocumentKind,
  read: DocumentRead,
  draft: Readonly<Record<string, string | boolean | number>>,
  prior: ReviewedDocument | null,
  fields: readonly { key: string }[],
) {
  const number = normalizedNumber(read.values.documentNumber);
  const previousNumber = normalizedNumber(draft.documentNumber);
  if (
    (draft.documentType && draft.documentType !== kind) ||
    (previousNumber && previousNumber !== number)
  )
    return null;
  const name = read.values.legalName?.normalize("NFKC").trim().replace(/\s+/g, " ").toUpperCase() ?? "";
  const edits =
    number && name && prior?.kind === kind && prior.number === number && prior.name === name
      ? { ...prior.edits }
      : {};
  const values = { ...read.values };
  const suggested = { ...values };
  for (const { key } of fields) {
    if (draft[key] !== undefined && draft[key] !== "") {
      values[key] = String(draft[key]);
      delete suggested[key];
    } else if (edits[key] !== undefined && values[key] !== undefined) {
      values[key] = edits[key];
    }
  }
  return {
    result: { ...read, values },
    suggested,
    reviewed: name && number ? { kind, number, name, edits } : null,
  };
}
