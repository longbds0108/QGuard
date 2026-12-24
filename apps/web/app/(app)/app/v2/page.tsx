import type { Metadata } from "next";
import { AccountSecurity } from "@/components/app/v2/security";

export const metadata: Metadata = { title: "Account security | QGuard" };

export default function Page() {
  return <AccountSecurity />;
}
