import type { ReactNode } from "react";
import { PublicShell } from "@/components/public/PublicShell";
import "../welcome.css";
import "./public.css";

export default function PublicLayout({ children }: { children: ReactNode }) {
  return <PublicShell>{children}</PublicShell>;
}
