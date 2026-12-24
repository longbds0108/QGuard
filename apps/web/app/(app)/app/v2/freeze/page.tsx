import type { Metadata } from "next";
import { EmergencyFreeze } from "@/components/app/v2/freeze";

export const metadata: Metadata = { title: "Emergency freeze | QGuard" };

export default function Page() {
  return <EmergencyFreeze />;
}
