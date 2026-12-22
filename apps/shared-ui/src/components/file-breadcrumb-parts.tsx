import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { useEditorState } from "@tiptap/react";
import { Fragment, type ReactNode } from "react";
import { headingNumberingKey, headingNumbers } from "@/lib/heading-numbering";
import { getFocusedSectionPath, showWholeNote } from "@/lib/section-focus";
import { IconTooltip } from "./icon-tooltip";
import { MiddleTruncate } from "./middle-truncate";
import { HeadingTitle } from "./table-of-contents";
import {
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "./ui/breadcrumb";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";

export function FileBreadcrumbList({ children, compact = false }: { children: ReactNode; compact?: boolean }) {
  return <BreadcrumbList className={`flex-nowrap gap-x-2.5 ${compact
    ? "@max-[20rem]/path:gap-x-1 @max-[20rem]/path:[&_button]:text-xs @max-[20rem]/path:[&_[data-slot=breadcrumb-page]]:text-xs"
    : "@max-[20rem]/path:gap-x-[7px]"} whitespace-nowrap [&>[data-slot=breadcrumb-item]]:min-w-0 [&>[data-slot=breadcrumb-item]]:overflow-hidden [&>[data-slot=breadcrumb-item]>*]:block [&>[data-slot=breadcrumb-item]>*]:overflow-hidden [&>[data-slot=breadcrumb-item]>*]:min-w-0 [&>[data-slot=breadcrumb-item]>*]:max-w-full [&>[data-slot=breadcrumb-separator]]:shrink-0`}>{children}</BreadcrumbList>;
}

const sectionNumbers = new WeakMap<PMNode, Map<number, string>>();

function SectionTitle({ title, node, number }: { title: string; node: PMNode | null; number?: string }) {
  const prefix = number ? `${number}\u00a0` : "";
  if (node?.children.some(child => child.type.name === "inlineMath")) {
    return <span className="block min-w-0 truncate [&_.katex]:text-[1em]" title={prefix + title}>{prefix}<HeadingTitle node={node} /></span>;
  }
  return <MiddleTruncate text={prefix + title} />;
}

export function useNoteBreadcrumb(editor: Editor | null) {
  const sectionPath =
    useEditorState({
      editor,
      // TipTap's snapshot can retain the previous editor until a transaction.
      // Read heading crumbs from the editor supplied by the caller.
      selector: () => {
        if (!editor) return [];
        const path = getFocusedSectionPath(editor);
        const { state } = editor;
        let numbers: Map<number, string> | undefined;
        if (path.length && headingNumberingKey.getState(state)) {
          numbers = sectionNumbers.get(state.doc);
          if (!numbers) {
            numbers = headingNumbers(state.doc);
            sectionNumbers.set(state.doc, numbers);
          }
        }
        return path.map(crumb => ({
          ...crumb,
          node: state.doc.nodeAt(crumb.pos),
          number: numbers?.get(crumb.pos),
        }));
      },
      equalityFn: (previous, next) => {
        if (previous === next) return true;
        if (!previous || !next) return false;
        return (
          previous.length === next.length &&
          previous.every(
            (crumb, index) =>
              crumb.pos === next[index].pos &&
              crumb.node === next[index].node &&
              crumb.number === next[index].number,
          )
        );
      },
    }) ?? [];

  const focusedSection = sectionPath[sectionPath.length - 1];
  const onWholeNote = () => {
    if (!editor || !focusedSection) return;
    const heading = editor.view.nodeDOM(focusedSection.pos);
    if (heading instanceof HTMLElement) showWholeNote(editor, heading);
    else editor.commands.showDocument();
  };
  return { sectionPath, onWholeNote };
}

// A lone heading named after its module would read “Logic / Notes › Logic”.
// Keep nested parents available for navigation and preserve numbered labels.
export function repeatsNoteLabel(title: string, moduleName?: string) {
  const label = title.trim().toLocaleLowerCase();
  return label === "notes" || label === moduleName?.trim().toLocaleLowerCase();
}

export function NoteSectionBreadcrumbs({ editor, sectionPath, windowDragRegion, moduleName }: {
  moduleName?: string;
  editor: Editor | null;
  sectionPath: ReturnType<typeof useNoteBreadcrumb>["sectionPath"];
  windowDragRegion?: boolean;
}) {
  if (sectionPath.length === 1 && !sectionPath[0].number && repeatsNoteLabel(sectionPath[0].title, moduleName)) return null;
  const hiddenSections = sectionPath.slice(0, -2);
  const visibleSections = sectionPath.slice(-2);
  const focusedSection = sectionPath[sectionPath.length - 1];

  return (
    <>
      {hiddenSections.length > 0 && (
        <>
          <BreadcrumbSeparator>›</BreadcrumbSeparator>
          <BreadcrumbItem className="-mx-[7px] shrink-0 overflow-visible!">
            <DropdownMenu>
              <IconTooltip label="Show parent sections">
                <DropdownMenuTrigger
                  render={
                    <Button
                      size="xs"
                      variant="ghost"
                      className="inline-flex! px-1.5 aria-expanded:bg-transparent aria-expanded:hover:bg-(--ghost-hover)"
                      aria-label="Show parent sections"
                    >
                      <BreadcrumbEllipsis className="size-4" />
                    </Button>
                  }
                />
              </IconTooltip>
              <DropdownMenuContent align="start">
                {hiddenSections.map(crumb => (
                  <DropdownMenuItem
                    key={crumb.pos}
                    onClick={() => editor?.commands.showSection(crumb.pos)}
                  >
                    <SectionTitle {...crumb} />
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </BreadcrumbItem>
        </>
      )}
      {visibleSections.map((crumb, index) => (
        <Fragment key={crumb.pos}>
          <BreadcrumbSeparator>{index === 0 && hiddenSections.length === 0 ? "›" : "/"}</BreadcrumbSeparator>
          <BreadcrumbItem className={crumb === focusedSection ? undefined : "shrink-[2]"}>
            {crumb === focusedSection ? (
              <BreadcrumbPage data-tauri-drag-region={windowDragRegion ? "deep" : undefined}><SectionTitle {...crumb} /></BreadcrumbPage>
            ) : (
              <BreadcrumbLink
                render={
                  <button type="button" className="rounded-sm focus-visible:outline-hidden focus-visible:inset-ring-2 focus-visible:inset-ring-ring" onClick={() => editor?.commands.showSection(crumb.pos)}>
                    <SectionTitle {...crumb} />
                  </button>
                }
              />
            )}
          </BreadcrumbItem>
        </Fragment>
      ))}
    </>
  );
}
