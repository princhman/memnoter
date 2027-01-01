import { memo } from "react";
import { renderReplyMarkdown } from "@/lib/agent-markdown";

export const ReplyMarkdown = memo(function ReplyMarkdown({ text }: { text: string }) {
  return <div className="agent-reply select-text"
    dangerouslySetInnerHTML={{ __html: renderReplyMarkdown(text) }} />;
});
