import { createFileRoute } from "@tanstack/react-router";
import { MyServices } from "@/components/my-services/MyServices";

export const Route = createFileRoute("/service-fulfillment/")({
  head: () => ({ meta: [{ title: "My services" }, { name: "robots", content: "noindex" }] }),
  component: MyServices,
});
