import type { Metadata } from "next";
import { Overview } from "@/components/app/overview";

export const metadata: Metadata = { title: "Overview | QGuard" };

export default function Page() {
  return <Overview />;
}
