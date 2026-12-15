"use client";

import { usePathname } from "next/navigation";

import { useChatOverlay } from "@/contexts/ChatContext";
import { isStandalonePage } from "@/lib/pageLayout";

export default function ContentWrapper({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const { mode } = useChatOverlay();

  if (isStandalonePage(pathname)) {
    return <>{children}</>;
  }

  const splitMargin = mode === "split" ? "lg:mr-[40%]" : "";

  return (
    <div
      className={`lg:ml-64 pt-14 pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pt-0 lg:pb-0 min-h-screen transition-[margin] duration-300 ease-in-out ${splitMargin}`}
    >
      {children}
    </div>
  );
}
