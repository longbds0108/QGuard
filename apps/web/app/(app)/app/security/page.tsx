import type { Metadata } from "next";
import { Security } from "@/components/app/security";

export const metadata: Metadata = { title: "Security | QGuard" };

export default function Page() {
  return <Security />;
}
