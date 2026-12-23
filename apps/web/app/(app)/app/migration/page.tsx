import type { Metadata } from "next";
import { Migration } from "@/components/app/migration";

export const metadata: Metadata = { title: "Migration | QGuard" };

export default function Page() {
  return <Migration />;
}
