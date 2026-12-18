// Parse once per webview, even in notes with hundreds of fold controls.
let template: HTMLTemplateElement | undefined;

export function foldChevron() {
  if (!template) {
    template = document.createElement("template");
    template.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
  }
  return template.content.cloneNode(true);
}
