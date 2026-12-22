// Tells a button the user tabbed to, which keeps its own Space and Enter, from
// one a click left focused, or a closing menu handed focus back to.
let tabbed = false;

if (typeof window !== "undefined") {
  window.addEventListener("keydown", (event) => { if (event.key === "Tab") tabbed = true; }, true);
  window.addEventListener("pointerdown", () => { tabbed = false; }, true);
}

export const focusedByTab = () => tabbed;
