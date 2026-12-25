import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/customer-file/$fileId")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const { readCustomerFile } = await import("@/lib/server/http/customer-file.server");
        return readCustomerFile(request, params.fileId);
      },
      ANY: () => new Response(null, { status: 405 }),
    },
  },
});
