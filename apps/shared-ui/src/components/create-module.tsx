import { action, formatKeys } from "@/lib/shortcuts";
import { ImportAnkiDialog } from "./import-anki";
import { stageImportedCards } from "./cards/card-browser-state";
import { IMPORT_ANKI_EVENT, IMPORT_FOLDER_EVENT } from "@/lib/app-events";
import { modulesCache, useModules } from "@/lib/modules";
import { queryClient } from "@/lib/query-client";
import { sidebarKey } from "@/lib/sidebar-layout";
import { capabilities } from "@/lib/backend";
import { ImportFolderDialog } from "./import-folder";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "./ui/dropdown-menu";
import { useMutation } from "@tanstack/react-query";
import { canOpenTourModule, createModuleFromDialog } from "@/lib/onboarding";
import { useCallback, useEffect, useState } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { NEW_MODULE_EVENT } from "@/lib/app-events";
import { FolderPlus, FolderUp, Layers, Plus } from "lucide-react";
import { NameDialog } from "./name-dialog";
import { SidebarGroupAction } from "./ui/sidebar";
import { useCommand, registerCommand } from "@/lib/commands";
import { IconTooltip } from "./icon-tooltip";

function refreshModules() {
  return Promise.all([
    modulesCache.invalidate(),
    queryClient.invalidateQueries({ queryKey: sidebarKey }),
  ]);
}

export function CreateModuleButton({ onNewFolder, folderPending }: { onNewFolder?: () => void; folderPending?: boolean }) {
  // With no modules the control stays in view, unless the page offers New module itself.
  const { data: modules } = useModules();
  const pageOffers = useRouterState({ select: state => ["/", "/cards", "/statistics"].includes(state.location.pathname) });
  const reveal = modules?.length === 0 && !pageOffers
    ? undefined : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 any-pointer-coarse:opacity-100";
  return <DropdownMenu>
    <IconTooltip label="New module" hint={formatKeys(action("module.new").keys)} side="right"><DropdownMenuTrigger render={<SidebarGroupAction aria-label="Add module" className={reveal} />}><Plus className="size-3" /></DropdownMenuTrigger></IconTooltip>
    <DropdownMenuContent side="right">
      <DropdownMenuItem onClick={() => window.dispatchEvent(new Event(NEW_MODULE_EVENT))}><Plus />New module</DropdownMenuItem>
      {onNewFolder && <DropdownMenuItem disabled={folderPending} onClick={onNewFolder}><FolderPlus />New folder</DropdownMenuItem>}
      {capabilities.folderImport && <DropdownMenuSeparator />}
      {capabilities.folderImport && <DropdownMenuItem onClick={() => window.dispatchEvent(new Event(IMPORT_ANKI_EVENT))}><Layers />Import cards…</DropdownMenuItem>}
      {capabilities.folderImport && <DropdownMenuItem onClick={() => window.dispatchEvent(new Event(IMPORT_FOLDER_EVENT))}><FolderUp />Import folder…</DropdownMenuItem>}
    </DropdownMenuContent>
  </DropdownMenu>;
}

const CreateModule = () => {
  const [name, setName] = useState("");
  const [open, setOpen] = useState(false);

  const openDialog = useCallback(() => setOpen(true), []);

  // The app menu and the welcome screen ask for the dialog too.
  useEffect(() => {
    const handleOpen = openDialog;
    window.addEventListener(NEW_MODULE_EVENT, handleOpen);
    return () => window.removeEventListener(NEW_MODULE_EVENT, handleOpen);
  }, [openDialog]);

  const navigate = useNavigate();
  const mutation = useMutation({
    mutationFn: createModuleFromDialog,
    onSuccess: ({ id: moduleId, tour }) => {
      void refreshModules();
      setName("");
      setOpen(false);
      if (!tour || canOpenTourModule(moduleId)) {
        void navigate({ to: "/$moduleId", params: { moduleId }, replace: tour });
      }
    },
  });

  const openImport = () => { window.dispatchEvent(new Event(IMPORT_FOLDER_EVENT)); };
  useCommand({ id: "module.new", icon: Plus, title: "New module", keywords: ["create", "note"], run: openDialog });
  useEffect(() => capabilities.folderImport ? registerCommand({ id: "module.import", icon: FolderUp, title: "Import folder…", keywords: ["obsidian", "markdown"], run: openImport }) : undefined, []);


  useEffect(() => capabilities.folderImport ? registerCommand({ id: "module.importAnki", icon: Layers, title: "Import cards…", keywords: ["anki", "apkg", "colpkg", "flashcards", "quizlet", "remnote", "csv", "tsv"], run: () => { window.dispatchEvent(new Event(IMPORT_ANKI_EVENT)); } }) : undefined, []);

  return (
    <>
    {capabilities.folderImport && <ImportAnkiDialog onImported={({ cardIds, modules }) => {
      if (cardIds.length) void navigate({ to: "/cards", search: { imported: stageImportedCards(cardIds) } });
      else if (modules[0]) void navigate({ to: "/$moduleId", params: { moduleId: modules[0].id } });
    }} />}
    {capabilities.folderImport && <ImportFolderDialog onImported={async moduleId => {
      await refreshModules();
      void navigate({ to: "/$moduleId", params: { moduleId } });
    }} />}
    <NameDialog subject="module" open={open} renaming={false} name={name} placeholder="Mathematics"
      pending={mutation.isPending} error={mutation.error?.message}
      onNameChange={value => {
        if (mutation.isError) mutation.reset();
        setName(value);
      }}
      onSave={() => mutation.mutate(name.trim())}
      onClose={() => {
        setName("");
        mutation.reset();
        setOpen(false);
      }} />
    </>
  );
};

export default CreateModule;
