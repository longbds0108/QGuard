import type { Metadata } from "next";
import { Assets } from "@/components/app/assets";

export const metadata: Metadata = { title: "Assets | QGuard" };

export default function Page() {
  return <Assets />;
}
