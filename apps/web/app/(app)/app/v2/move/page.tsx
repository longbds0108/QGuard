import type { Metadata } from "next";
import { MoveToV2 } from "@/components/app/v2/move";

export const metadata: Metadata = { title: "Move to version 2 | QGuard" };

export default function Page() {
  return <MoveToV2 />;
}
