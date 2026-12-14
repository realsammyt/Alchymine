import type { ReactNode } from "react";
import { publicMetadata } from "@/lib/publicSite";

export const metadata = publicMetadata("/purpose", "Free purpose planner and personal experiment",
  "Reflect on what matters, choose a five-minute action and set a date to look back. Download your plan without signing up.");

export default function PurposeLayout({ children }: { children: ReactNode }) {
  return children;
}
