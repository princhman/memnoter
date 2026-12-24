import { useId, useMemo } from "react";
import { useSelector } from "@tanstack/react-store";
import { Check } from "lucide-react";
import { appStore, setCitationStyle } from "@/lib/store";
import { CITATION_STYLES, createCitationFormatter, type CslItem } from "@/lib/references";
import { settingsCopy } from "./settings-copy";

const sample: CslItem = {
  id: "sample", type: "article-journal", title: "Deep learning", "container-title": "Nature",
  author: [{ family: "LeCun", given: "Yann" }, { family: "Bengio", given: "Yoshua" }, { family: "Hinton", given: "Geoffrey" }],
  issued: { "date-parts": [[2015, 5]] }, volume: "521", issue: "7553", page: "436-444", DOI: "10.1038/nature14539",
};

/** Each style with the same paper written its way, to pick by looking. */
export function CitationStylePicker() {
  const style = useSelector(appStore, state => state.citationStyle);
  const name = useId();
  const previews = useMemo(() => CITATION_STYLES.map(({ id, label }) => {
    const formatter = createCitationFormatter([sample], id);
    return { id, label, cite: formatter.cite([{ id: "sample", locator: "438" }]), entry: formatter.bibliography()[0] };
  }), []);
  return <fieldset id={settingsCopy.citationStyle.id} className="flex scroll-mt-4 flex-col gap-2">
    <legend className="font-medium">{settingsCopy.citationStyle.label}</legend>
    <p className="pt-1 text-sm text-muted-foreground">{settingsCopy.citationStyle.description}</p>
    <div className="flex flex-col gap-1">
      {previews.map(preview => <label key={preview.id} data-citation-style={preview.id}
        className="relative flex cursor-pointer gap-3 rounded-lg p-3 hover:bg-muted has-checked:bg-accent has-checked:text-accent-foreground has-focus-visible:inset-ring-2 has-focus-visible:inset-ring-ring">
        <input type="radio" name={name} value={preview.id} aria-label={preview.label} checked={style === preview.id}
          onChange={() => setCitationStyle(preview.id)} className="sr-only" />
        <Check aria-hidden="true" className={`mt-0.5 size-4 shrink-0 text-link ${style === preview.id ? "" : "invisible"}`} />
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex flex-wrap items-baseline gap-x-3">
            <span className="text-sm font-medium">{preview.label}</span>
            <span className="text-sm">{preview.cite}</span>
          </span>
          <span className="break-words text-xs leading-relaxed">
            {preview.entry.runs.map((run, index) => run.italic ? <i key={index}>{run.text}</i> : <span key={index}>{run.text}</span>)}
          </span>
        </span>
      </label>)}
    </div>
  </fieldset>;
}
