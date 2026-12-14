"use client";

import { usePathname } from "next/navigation";
import ChatBubble from "@/components/chat/ChatBubble";
import FeedbackButton from "./FeedbackButton";
import { isStandalonePage } from "@/lib/pageLayout";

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
