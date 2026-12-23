import type { Metadata } from "next";
import { Activity } from "@/components/app/activity";

export const metadata: Metadata = { title: "Activity | QGuard" };

export default function Page() {
  return <Activity />;
}
