import { Kbd } from "@/components/ui/kbd";
import { action, formatKeys, HOME_ACTION_IDS } from "@/lib/shortcuts";

const HOME_ACTIONS = HOME_ACTION_IDS.map(action);

export function ShortcutList() {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 px-2 text-sm">
      {HOME_ACTIONS.map(({ keys, title }) => (
        <div key={title} className="contents">
          <dt><Kbd>{formatKeys(keys)}</Kbd></dt>
          <dd>{title}</dd>
        </div>
      ))}
    </dl>
  );
}
