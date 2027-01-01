import { useState } from "react";
import type { PastedField, Placed } from "./place-pasted";

/** What a pasted text filled in by a guess, until somebody looks at it (Guess). */
export function useGuesses() {
  const [guessed, setGuessed] = useState<ReadonlySet<PastedField>>(new Set());
  const looked = (fields: readonly PastedField[]) => setGuessed((now) => new Set([...now].filter((other) => !fields.includes(other))));
  return {
    any: guessed.size > 0, looked,
    mark: (fields: readonly PastedField[]) => setGuessed(new Set(fields)),
    guess: (name: PastedField) => ({ on: guessed.has(name), onLook: () => looked([name]) }),
  };
}

/** The guest's fields with what the text filled in. */
export const withPasted = ({ name, phone, email }: Placed["set"]) => (guest: { name: string; phone: string; email: string }) =>
  ({ name: name ?? guest.name, phone: phone ?? guest.phone, email: email ?? guest.email });
