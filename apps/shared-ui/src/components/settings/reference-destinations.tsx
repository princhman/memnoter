import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSelector } from "@tanstack/react-store";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { call } from "@/lib/backend";
import { useModules } from "@/lib/modules";
import { useReferences } from "@/lib/references/library";
import { appStore, setReferenceDestinations } from "@/lib/store";
import { documentsKey } from "@/lib/use-documents";
import { settingsCopy } from "./settings-copy";

type Option = { id: string; name: string };
type Folder = { kind: string; id: string; name: string; module_id?: string; deleted?: boolean };

/** A dropdown whose first choice is the fallback, stored as no value. */
function Picker({ label, value, fallback, options, onChange }: {
  label: string; value: string; fallback: string; options: Option[]; onChange: (id: string) => void;
}) {
  const chosen = options.find(option => option.id === value);
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="secondary" size="sm" aria-label={`${label}: ${chosen?.name ?? fallback}`} className="min-w-0 max-w-full" />}>
      <span className="truncate">{chosen?.name ?? fallback}</span><ChevronDown />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="w-auto max-w-[min(20rem,90vw)]">
      <DropdownMenuRadioGroup value={chosen?.id ?? ""} onValueChange={id => onChange(id as string)}>
        {[{ id: "", name: fallback }, ...options].map(option => <DropdownMenuRadioItem key={option.id} value={option.id} closeOnClick>
          <span className="truncate">{option.name}</span>
        </DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}

/** Where the browser extension puts references and saved pages. */
export function ReferenceDestinationPickers() {
  const destinations = useSelector(appStore, state => state.referenceDestinations);
  const { data: modules = [] } = useModules();
  const reference = destinations.reference;
  const page = destinations.page;
  const { data: library } = useReferences(reference?.moduleId ?? "", !!reference);
  const { data: folderItems } = useQuery({ queryKey: [...documentsKey, "folders"], queryFn: () => call<Folder[]>("file_folder_items") });
  const folders = useMemo(() => (folderItems ?? []).filter(item => item.kind === "folder" && !item.deleted && item.module_id === page?.moduleId),
    [folderItems, page?.moduleId]);
  const row = "flex flex-wrap items-center gap-2";
  return <div id={settingsCopy.destinations.id} className="flex scroll-mt-4 flex-col gap-3">
    <div className="flex flex-col gap-1">
      <h2 className="font-medium">{settingsCopy.destinations.label}</h2>
      <p className="text-sm text-muted-foreground">{settingsCopy.destinations.description}</p>
    </div>
    <div className={row}>
      <span className="w-28 text-sm">References</span>
      <Picker label="Module for references" fallback="Last used" value={reference?.moduleId ?? ""} options={modules}
        onChange={moduleId => setReferenceDestinations({ ...destinations, reference: moduleId ? { moduleId } : undefined })} />
      {reference && <Picker label="Group for references" fallback="No group" value={reference.groupId ?? ""} options={library?.groups ?? []}
        onChange={groupId => setReferenceDestinations({ ...destinations, reference: { ...reference, groupId: groupId || undefined } })} />}
    </div>
    <div className={row}>
      <span className="w-28 text-sm">Saved pages</span>
      <Picker label="Module for saved pages" fallback="Last used" value={page?.moduleId ?? ""} options={modules}
        onChange={moduleId => setReferenceDestinations({ ...destinations, page: moduleId ? { moduleId } : undefined })} />
      {page && <Picker label="Folder for saved pages" fallback="No folder" value={page.folderId ?? ""} options={folders}
        onChange={folderId => setReferenceDestinations({ ...destinations, page: { ...page, folderId: folderId || undefined } })} />}
    </div>
  </div>;
}
