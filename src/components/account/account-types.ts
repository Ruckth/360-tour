import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";

/** Response shapes of the signed-in guest account API (`convex/pos/guestAccount.ts`). */
type Ref = typeof api.pos.guestAccount;

export type GuestAccount = FunctionReturnType<Ref["account"]>;
export type UnlinkedAccount = Extract<GuestAccount, { status: "unlinked" }>;
export type Overview = NonNullable<FunctionReturnType<Ref["overview"]>>;
export type OpenBills = NonNullable<FunctionReturnType<Ref["bills"]>>;
export type BookingList = NonNullable<FunctionReturnType<Ref["bookings"]>>;
export type BookingRow = BookingList["current"][number];
export type BookingStatus = BookingRow["status"];
export type BookingDetail = NonNullable<FunctionReturnType<Ref["booking"]>>;
export type PointsPage = NonNullable<FunctionReturnType<Ref["points"]>>;
export type PointsEntry = PointsPage["entries"][number];
export type PointsSummary = Overview["points"];
export type Wallet = NonNullable<FunctionReturnType<Ref["wallet"]>>;
export type WalletItem = Wallet["items"][number];
export type Membership = NonNullable<Wallet["membership"]>;
export type Profile = NonNullable<FunctionReturnType<Ref["profile"]>>;
export type Consent = NonNullable<FunctionReturnType<Ref["consent"]>>;
export type ConsentChannel = Consent["channels"][number]["channel"];
