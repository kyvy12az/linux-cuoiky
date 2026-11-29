import { createFileRoute } from "@tanstack/react-router";
import { MarketDashboard } from "@/components/market-dashboard";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Theo dõi linh kiện | Giám sát linh kiện" },
      {
        name: "description",
        content: "Theo dõi giá, tồn kho và nguồn cung linh kiện điện tử theo khu vực.",
      },
      { property: "og:title", content: "Theo dõi linh kiện | Giám sát linh kiện" },
      {
        property: "og:description",
        content: "Theo dõi giá, tồn kho và nguồn cung linh kiện điện tử theo khu vực.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Index,
});

function Index() {
  return <MarketDashboard />;
}
