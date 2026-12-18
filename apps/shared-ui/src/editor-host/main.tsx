import { Toaster } from "@/components/ui/sonner";
import { RouterProvider } from "@tanstack/react-router";
import { editorRouter } from "./router";
import { useEffect } from "react";
import { bootstrapNotes } from "@/lib/bootstrap";
import { onCardsChanged } from "@/lib/card-events";
import { postNativeEvent } from "@/lib/backend";
import ReactDOM from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { ActiveEditorProvider } from "@/lib/active-editor-context";
import { queryClient } from "@/lib/query-client";
import "../App.css";
import "katex/dist/katex.min.css";
import "./host.css";

import "./theme";
import "./controls.css";

// Keep this in the editor entry: review-native.html only renders card faces.
function CardBackfill() {
  useEffect(() => {
    const notify = () => postNativeEvent("cardsChanged");
    const stop = onCardsChanged(notify);
    void bootstrapNotes().then(notify).catch(error => console.error("Failed to initialize native notes:", error));
    return stop;
  }, []);
  return null;
}

// Native waits on the bridge installed by this mount, before it can open a note.
flushSync(() => ReactDOM.createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <ActiveEditorProvider><CardBackfill /><Toaster offset={{ bottom: "calc(var(--native-bottom-inset, 0px) + 16px)" }} /><RouterProvider router={editorRouter} /></ActiveEditorProvider>
  </QueryClientProvider>,
));
