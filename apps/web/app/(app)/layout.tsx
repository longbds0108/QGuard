import type { Viewport } from "next";
import { Shell } from "@/components/app/shell";
import "./app.css";

export const viewport: Viewport = { themeColor: "#080d14" };

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <Shell>{children}</Shell>;
}
