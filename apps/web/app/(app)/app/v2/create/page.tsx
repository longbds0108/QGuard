import type { Metadata } from "next";
import { CreateV2 } from "@/components/app/v2/create";

export const metadata: Metadata = { title: "Create a version 2 account | QGuard" };

export default function Page() {
  return <CreateV2 />;
}
