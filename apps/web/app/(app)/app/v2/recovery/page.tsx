import type { Metadata } from "next";
import { RecoveryCenter } from "@/components/app/v2/recovery-center";

export const metadata: Metadata = { title: "Recovery Center | QGuard" };

export default function Page() {
  return <RecoveryCenter />;
}
