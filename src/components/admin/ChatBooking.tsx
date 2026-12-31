import { useState } from "react";
import { useConvex, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { HeardFrom } from "convex/shared/heardFrom";
import type { AdminSession } from "@/components/admin/admin-chat-types";
import { NewBookingDialog } from "@/components/admin/NewBookingDialog";
import type { AdminProperty } from "@/components/admin/admin-bookings-shared";

/** The chats a booking can say it was heard of through; staff can untap it. */
const HEARD_FROM_CHANNEL: Partial<Record<AdminSession["channel"] & string, HeardFrom>> = { line: "line", facebook: "facebook", instagram: "instagram" };

/** "New booking" opened from a chat, filled with what the chat knows and tied to it. */
export default function ChatBooking({ session, onClose, onBooked }: {
  session: AdminSession;
  onClose: () => void;
  /** The stay is made; `summary` is it worded for the guest. */
  onBooked: (summary: string | null) => void;
}) {
  const convex = useConvex();
  const properties = useQuery(api.catalog.properties.adminList, {}) as AdminProperty[] | undefined;
  const chat = useQuery(api.bookings.admin.chatBooking, { sessionId: session._id });
  // The form goes as soon as the stay is made, while its summary is still being worded.
  const [made, setMade] = useState(false);
  if (made || !properties || chat === undefined) return null;
  return (
    <NewBookingDialog
      properties={properties.filter((property) => property.status !== "draft")}
      prefill={{
        propertyId: properties.find((property) => property.slug === session.propertySlug)?._id,
        guestName: session.visitorName,
        guestPhone: session.visitorPhone ?? (session.channel === "whatsapp" ? session.visitorContactHandle : undefined),
        guestLocale: chat?.locale,
        heardFrom: HEARD_FROM_CHANNEL[session.channel ?? "web"],
        bookedThrough: session.channel === "line" || session.channel === "whatsapp" ? session.channel : undefined,
      }}
      chatSessionId={session._id}
      onClose={onClose}
      onCreated={() => {
        setMade(true);
        void convex.query(api.bookings.admin.chatBooking, { sessionId: session._id })
          .then((booked) => onBooked(booked?.summary ?? null), () => onBooked(null));
      }}
      onBlockInstead={onClose}
    />
  );
}
