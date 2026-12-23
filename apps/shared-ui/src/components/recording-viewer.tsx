import type { ComponentProps } from "react";
import type { PdfViewer } from "./pdf-viewer";
import { Recording } from "./recording-block";

export function RecordingViewer({ doc, trailing }: ComponentProps<typeof PdfViewer>) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {trailing && <div className="flex justify-end gap-2 px-3">{trailing}</div>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-2xl p-4">
          <Recording key={doc.id} doc={doc} open />
        </div>
      </div>
    </div>
  );
}
