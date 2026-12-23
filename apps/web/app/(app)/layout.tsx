import { Shell } from "@/components/app/shell";
import "./app.css";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <Shell>{children}</Shell>;
}
