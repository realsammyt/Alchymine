"use client";

import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { isStandalonePage } from "@/lib/pageLayout";

// These sit in the root layout, where a failed download would otherwise take
// the whole page down. Without them the page still works.
const optional = (load: () => Promise<{ default: () => React.ReactNode }>) =>
  dynamic(() => load().catch(() => ({ default: () => null })), { ssr: false });

const ChatBubble = optional(() => import("@/components/chat/ChatBubble"));
const FeedbackButton = optional(() => import("./FeedbackButton"));

export default function SiteExtras() {
  const pathname = usePathname();
  if (isStandalonePage(pathname)) return null;
  return (
    <>
      <ChatBubble />
      <FeedbackButton />
    </>
  );
}
