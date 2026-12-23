import type { Metadata } from "next";
import { AccountPage } from "@/components/app/account";

export const metadata: Metadata = { title: "Smart Account | QGuard" };

export default function Page() {
  return <AccountPage />;
}
