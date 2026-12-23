import type { Metadata } from "next";
import { Recovery } from "@/components/app/recovery";

export const metadata: Metadata = { title: "Recovery | QGuard" };

export default function Page() {
  return <Recovery />;
}
