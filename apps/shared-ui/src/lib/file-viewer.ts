import { createElement, useEffect, useState, type ComponentType, type ReactNode } from "react";
import type { DocumentRecord } from "./documents";
import type { PdfPaneOrigin } from "./pdf-destinations";

export type DocumentViewerProps = {
  doc: DocumentRecord;
  fullscreen?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
  nativeTools?: boolean;
  filesPreview?: boolean;
  notePane?: boolean;
  paneModuleId?: string;
  originPane?: PdfPaneOrigin;
  worksheetReference?: boolean;
  quoteInNote?: boolean;
  initialPage?: number;
};

export type Viewer = ComponentType<DocumentViewerProps>;

// React may hold a Suspense fallback for ~300 ms even after a cached import.
// Mount the viewer as soon as its module resolves, including on the first open.
export function fileViewer<M extends { default: Viewer }>(importViewer: () => Promise<M>) {
  let loaded: Viewer | undefined;
  let pending: Promise<M> | undefined;
  function load() {
    return pending ??= importViewer().then(module => {
      loaded = module.default;
      return module;
    }).catch(error => {
      pending = undefined;
      throw error;
    });
  }
  function FileViewer(props: DocumentViewerProps) {
    const [Component, setComponent] = useState(() => loaded);
    useEffect(() => {
      if (Component) return;
      let active = true;
      void load().then(module => {
        if (active) setComponent(() => module.default);
      }, error => {
        if (active) setComponent(() => { throw error; });
      });
      return () => { active = false; };
    }, [Component]);
    return Component ? createElement(Component, props)
      : createElement("p", { className: "p-8 text-center text-sm text-muted-foreground" }, "Loading document…");
  }
  return { load, viewer: FileViewer };
}
