import type { Metadata } from "next";
import { Scanner } from "@/components/app/scanner";

export const metadata: Metadata = { title: "Scanner | QGuard" };

export default function Page() {
  return <Scanner />;
}
