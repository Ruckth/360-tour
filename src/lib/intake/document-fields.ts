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

function passportFields(text: string, today: Date): DocumentRead {
  const lines = text
    .toUpperCase()
    .split(/\r?\n/)
    .map((line) => line.replace(/\s/g, ""));
  const index = lines.findIndex((line) =>
    /^P[A-Z<][A-Z<]{3}[A-Z<]{39}$/.test(line),
  );
  const second = lines[index + 1];
  if (index < 0 || !second || !/^[A-Z0-9<]{44}$/.test(second)) {
    return {
      values: {},
      warnings: [
        "Include both complete machine-readable lines at the bottom of the passport page.",
      ],
    };
  }
  const result = parse([lines[index], second]);
  const checked = (field: string) =>
    result.details.some((detail) => detail.field === field && detail.valid);
  const values: Record<string, string> = { documentType: "passport" };
  const warnings: string[] = [];
  const f = result.fields;
  if (f.firstName && f.lastName)
    values.legalName = [f.firstName, f.lastName].join(" ");
  if (f.nationality && checked("nationality"))
    values.nationality = f.nationality;
  if (f.documentNumber && checked("documentNumberCheckDigit"))
    values.documentNumber = f.documentNumber;
  const birth = passportDate(f.birthDate, today, false);
  if (
    birth &&
    checked("birthDateCheckDigit") &&
    birth <= today.toISOString().slice(0, 10)
  )
    values.dateOfBirth = birth;
  const expiry = passportDate(f.expirationDate, today, true);
  if (
    expiry &&
    checked("expirationDateCheckDigit") &&
    expiry < today.toISOString().slice(0, 10)
  )
    warnings.push(
      "The passport appears to have expired. Inspect the original.",
    );
  if (!result.valid)
    warnings.push(
      "Some passport checks failed. Verify the original or enter the details manually.",
    );
  return { values, warnings };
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

/** OCR output is transient. Only caller-approved fields can leave this parser. */
export function readDocumentFields(
  kind: DocumentKind,
  text: string,
  allowed: readonly string[],
  today = new Date(),
): DocumentRead {
  const result =
    kind === "passport" ? passportFields(text, today) : thaiFields(text);
  return {
    warnings: result.warnings,
    values: Object.fromEntries(
      Object.entries(result.values).filter(([key]) => allowed.includes(key)),
    ),
  };
}
