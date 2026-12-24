import type { Metadata } from "next";
import { KeysAndGuardians } from "@/components/app/v2/guardians";

export const metadata: Metadata = { title: "Keys and guardians | QGuard" };

export default function Page() {
  return <KeysAndGuardians />;
}
