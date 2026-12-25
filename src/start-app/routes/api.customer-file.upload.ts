import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/customer-file/upload")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { sendCustomerFile } = await import("@/lib/server/http/customer-file.server");
        return sendCustomerFile(request);
      },
      ANY: () => new Response(null, { status: 405 }),
    },
  },
});
