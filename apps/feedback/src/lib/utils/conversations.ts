export type Status = "received" | "answered" | "done";
export type Summary = { id: string; title: string; status: Status; unread: boolean; updatedAt: string };
export type SharedFile = { name: string; type: string; url: string };
export type Entry = { id: string; from: "you" | "team"; author: string | null; text: string; at: string; files: SharedFile[] };
export type Conversation = { id: string; status: Status; title: string; unread: boolean; entries: Entry[] };

export const statusLabels: Record<Status, string> = { received: "Received", answered: "Answered", done: "Done" };

export function date(value: string, time = false) {
    const at = new Date(value);
    return at.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        year: at.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
        ...(time ? { hour: "numeric", minute: "2-digit" } : {}),
    });
}

/** Runs `load` when the window is looked at again, never on a timer. */
export function onReturn(load: () => void) {
    let last = Date.now();
    const check = () => {
        if (document.visibilityState !== "visible" || Date.now() - last < 30_000) return;
        last = Date.now();
        load();
    };
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
}
