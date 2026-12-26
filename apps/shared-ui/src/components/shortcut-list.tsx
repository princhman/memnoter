import { Kbd } from "@/components/ui/kbd";
import { capabilities } from "@/lib/backend";
import { action, formatKeys, HOME_ACTION_IDS } from "@/lib/shortcuts";

const HOME_ACTIONS = HOME_ACTION_IDS.map(action);
// Desktop only: the iPhone and iPad list comes from HOME_ACTION_IDS.
const CARD_ACTIONS = ["navigation.review", "navigation.all.review", "navigation.cards", "navigation.all.cards", "navigation.statistics", "review.today", "review.good", "review.grade", "review.edit", "review.replay", "review.suspend", "review.bury", "review.flag", "history.undo", "history.redo"].map(action);
const TODO_ACTIONS = ["navigation.todo", "navigation.all.todo", "todo.add"].map(action);
const MAC_NAVIGATION_ACTIONS = ["navigation.back", "navigation.forward"].map(action);

export function ShortcutList() {
  const actions = [...HOME_ACTIONS, ...CARD_ACTIONS, ...TODO_ACTIONS, ...(capabilities.nativeMenu ? MAC_NAVIGATION_ACTIONS : [])];
  return (
    <div className="@container">
      <dl className="grid gap-y-2 text-sm @min-[16rem]:grid-cols-[auto_minmax(0,1fr)] @min-[16rem]:gap-x-2 @min-[16rem]:gap-y-1 @min-[22rem]:gap-x-4">
        {actions.map(({ id, keys, title }) => (
          <div key={id} className="grid min-w-0 gap-0.5 @min-[16rem]:contents">
            <dt><Kbd>{formatKeys(keys)}</Kbd></dt>
            <dd className="[overflow-wrap:anywhere]">{title}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
