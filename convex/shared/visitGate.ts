export type VisitGate = { kind: 'open' } | { kind: 'blocked'; code: string; message: string };
export const openGate: VisitGate = { kind: 'open' };
