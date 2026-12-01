import { parse } from "mrz";

export type DocumentKind = "thaiId" | "passport";
export interface DocumentRead {
  values: Record<string, string>;
  warnings: string[];
}

function thaiIdValid(digits: string) {
  const sum = [...digits.slice(0, 12)].reduce(
    (total, d, i) => total + Number(d) * (13 - i),
    0,
  );
  return digits.length === 13 && (11 - (sum % 11)) % 10 === Number(digits[12]);
}

function isoDate(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date.toISOString().slice(0, 10)
    : undefined;
}

function passportDate(
  raw: string | null | undefined,
  today: Date,
  expiration: boolean,
) {
  if (!raw || !/^\d{6}$/.test(raw)) return;
  const year = today.getUTCFullYear();
  let full = year - (year % 100) + Number(raw.slice(0, 2));
  if (expiration && full < year - 50) full += 100;
  if (full > year + (expiration ? 50 : 0)) full -= 100;
  return isoDate(full, Number(raw.slice(2, 4)), Number(raw.slice(4)));
}

export const MISSING_PASSPORT_NAME = "Enter the legal name as printed on the passport.";

export interface PassportMrz {
  header: string;
  numberLine: string;
}
type PassportRead = DocumentRead & { nameEvidence?: PassportMrz };

export function passportMrzPairs(text: string): PassportMrz[] {
  const lines = text
    .toUpperCase()
    .split(/\r?\n/)
    .map((line) => line.replace(/\s/g, ""))
    .filter(Boolean);
  return lines.flatMap((header, i) => {
    if (!/^[A-Z0-9<]{44}$/.test(lines[i + 1] ?? "")) return [];
    const complete = /^P[A-Z<][A-Z<]{3}[A-Z<]{39}$/.test(header);
    const partial = /^P[A-Z<][A-Z][A-Z<]{2}[A-Z<]{6,60}$/.test(header) && header.slice(5).includes("<");
    return complete || partial ? [{ header, numberLine: lines[i + 1] }] : [];
  });
}

export function analyzePassport(text: string, allowed: readonly string[], today = new Date()): PassportRead {
  const pairs = passportMrzPairs(text);
  const unreadable = {
    values: {},
    warnings: ["Include both complete machine-readable lines at the bottom of the passport page."],
  };
  if (pairs.length > 1) return { values: {}, warnings: ["Scan one passport at a time."] };
  if (!pairs.length) return unreadable;
  const [mrz] = pairs;
  const { header, numberLine } = mrz;
  const hasNameLine = header.length === 44;
  // A damaged name line can accompany a fully intact TD3 number line. Give the
  // parser only the observed document prefix in that case and withhold the name.
  const result = parse([hasNameLine ? header : header.slice(0, 5).padEnd(44, "<"), numberLine]);
  const checked = (field: string) =>
    result.details.some((detail) => detail.field === field && detail.valid);
  const identityChecked = [
    "documentNumberCheckDigit",
    "birthDateCheckDigit",
    "expirationDateCheckDigit",
    "compositeCheckDigit",
  ].every(checked);
  if (!hasNameLine && !identityChecked) {
    return unreadable;
  }
  const values: Record<string, string> = { documentType: "passport" };
  const warnings: string[] = [];
  const f = result.fields;
  // Strip only trailing padding. Embedded padding or a run of OCR-misread
  // chevrons needs corroboration from the printed name, even on a 44-column line.
  const nameZone = header.slice(5).replace(/<+$/, "");
  const clearName = /^[A-Z]+(?:<[A-Z]+)*<<[A-Z]+(?:<[A-Z]+)*$/.test(nameZone) && !/L{5,}/.test(nameZone);
  if (hasNameLine && clearName && f.firstName && f.lastName) {
    values.legalName = [f.firstName, f.lastName].join(" ");
  } else if (allowed.includes("legalName")) {
    warnings.push(MISSING_PASSPORT_NAME);
  }
  if (f.nationality && checked("nationality")) values.nationality = f.nationality;
  if (f.documentNumber && checked("documentNumberCheckDigit")) values.documentNumber = f.documentNumber;
  const birth = passportDate(f.birthDate, today, false);
  if (birth && checked("birthDateCheckDigit") && birth <= today.toISOString().slice(0, 10))
    values.dateOfBirth = birth;
  const expiry = passportDate(f.expirationDate, today, true);
  if (expiry && checked("expirationDateCheckDigit") && expiry < today.toISOString().slice(0, 10))
    warnings.push("The passport appears to have expired. Inspect the original.");
  if (!result.valid)
    warnings.push("Some passport checks failed. Verify the original or enter the details manually.");
  return {
    values: allowedFields(values, allowed),
    warnings,
    nameEvidence: identityChecked && allowed.includes("legalName") && !values.legalName
      ? mrz
      : undefined,
  };
}

const months = [
  "JAN",
  "FEB",
  "MAR",
  "APR",
  "MAY",
  "JUN",
  "JUL",
  "AUG",
  "SEP",
  "OCT",
  "NOV",
  "DEC",
];

function thaiFields(text: string): DocumentRead {
  const values: Record<string, string> = {};
  const candidates = text.match(/(?<!\d)\d(?:[ -]?\d){12}(?!\d)/g) ?? [];
  const number = candidates
    .map((value) => value.replace(/\D/g, ""))
    .find(thaiIdValid);
  if (number) values.documentNumber = number;
  const thaiName = text
    .match(
      /(?:ชื่อตัวและชื่อสกุล|ชื่อตัวและนามสกุล|ชื่อและนามสกุล)[ :\t]*(?:นาย|นางสาว|นาง|น\.ส\.)?[ \t]*([ก-๙][ก-๙ \t.-]*[ \t]+[ก-๙][ก-๙.-]*)/u,
    )?.[1]
    ?.trim();
  const given = text
    .match(
      /\bName\s+(?:(?:Mr|Miss|Mrs)\.?\s+)?([A-Za-z][A-Za-z '-]*?)(?=\s+Last\s+name\b|[\r\n]|$)/i,
    )?.[1]
    ?.trim();
  const family = text
    .match(/\bLast\s+name\s+([A-Za-z][A-Za-z '-]*)/i)?.[1]
    ?.trim();
  if (thaiName) values.legalName = thaiName;
  else if (given && family) values.legalName = [given, family].join(" ");
  const dob = text.match(
    /Date\s+of\s+Birth[ .:]*(\d{1,2})\s+([a-z]{3})\.?\s+(\d{4})/i,
  );
  if (dob) {
    const date = isoDate(
      Number(dob[3]),
      months.indexOf(dob[2].toUpperCase()) + 1,
      Number(dob[1]),
    );
    if (date) values.dateOfBirth = date;
  }
  if (Object.keys(values).length) values.documentType = "thaiId";
  return {
    values,
    warnings: number
      ? []
      : [
          "The ID number could not be verified. Recheck the card or type the number.",
        ],
  };
}

function allowedFields(values: DocumentRead["values"], allowed: readonly string[]) {
  return Object.fromEntries(
    Object.entries(values).filter(([key]) => allowed.includes(key)),
  );
}

/** Only caller-approved fields can leave this parser. */
export function readDocumentFields(
  kind: DocumentKind,
  text: string,
  allowed: readonly string[],
  today = new Date(),
): DocumentRead {
  const { values, warnings } = kind === "passport"
    ? analyzePassport(text, allowed, today)
    : thaiFields(text);
  return { values: kind === "thaiId" ? allowedFields(values, allowed) : values, warnings };
}
