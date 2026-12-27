import { settingsCopy } from "./settings-copy";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { call as invoke, capabilities } from "@/lib/backend";

type SpellingLanguages = { available: string[]; selected: string | null };

const languageNames = new Intl.DisplayNames(undefined, { type: "language" });
const languageName = (tag: string) => {
  try { return languageNames.of(tag) ?? tag; } catch { return tag; }
};

// The editor's spell checker runs in the Windows display language unless the
// user picks one here. WebView2 reads it only at launch.
export default function SpellingSection() {
  const queryClient = useQueryClient();
  const { data, error, isPending } = useQuery({
    queryKey: ["spelling-languages"],
    queryFn: () => invoke<SpellingLanguages>("spelling_languages"),
    enabled: capabilities.spelling,
  });
  const change = useMutation({
    mutationFn: (language: string | null) => invoke("set_spelling_language", { language }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["spelling-languages"] }),
  });
  if (!capabilities.spelling) return null;
  const selected = data?.selected ?? "";
  const available = data?.available ?? [];
  return (
    <section className="flex flex-col gap-3">
      <label className="flex flex-col items-start justify-between gap-3 @min-[28rem]:flex-row @min-[28rem]:gap-4">
        <div className="flex flex-col gap-1">
          <h2 id={settingsCopy.spelling.id} className="font-medium">{settingsCopy.spelling.label}</h2>
          <p className="text-sm text-muted-foreground">
            {settingsCopy.spelling.description}
          </p>
        </div>
        <select value={selected} disabled={!available.length || change.isPending}
          onChange={event => change.mutate(event.target.value || null)}
          className="form-menu-select min-h-8 w-full max-w-56 min-w-0 shrink-0 rounded-lg bg-muted px-2.5 py-1 text-sm text-foreground disabled:cursor-default disabled:opacity-50">
          <option value="">{isPending ? "Loading languages…" : available.length ? "Windows display language" : error ? "Languages unavailable" : "No languages available"}</option>
          {available.map(tag => <option key={tag} value={tag}>{languageName(tag)}</option>)}
        </select>
      </label>
      {(error || change.isError) && (
        <p role="alert" className="wrap-anywhere whitespace-pre-line text-sm text-destructive">
          {String(error ?? change.error)}
        </p>
      )}
    </section>
  );
}
