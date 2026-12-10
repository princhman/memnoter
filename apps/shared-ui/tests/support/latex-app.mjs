// A byte-backed desktop bridge: refreshes reopen the last persisted ZIP.
export function latexApp() {
  const state = JSON.parse(localStorage.getItem('latex-app') ?? 'null') ?? { records: [], content: {}, saves: 0 };
  const persist = () => localStorage.setItem('latex-app', JSON.stringify(state));
  window.latexApp = state;
  window.installTestBridge({ tauri: { invoke: async (command, args) => {
    if (command.startsWith('plugin:')) return 1;
    if (command === 'modules') return [{ id: 'module', name: 'Research' }];
    if (command === 'list_documents') return structuredClone(state.records);
    if (command === 'add_document_bytes') {
      const record = { id: 'latex-' + state.records.length, moduleId: args.moduleId, moduleName: 'Research', kind: 'latex', name: args.name, size: args.bytes.length, pageCount: null, createdAt: 1, available: true, contentId: 'v0' };
      state.records.push(record); state.content[record.id] = btoa(String.fromCharCode(...args.bytes)); persist(); return structuredClone(record);
    }
    if (command === 'read_document_content') return { contentId: state.records.find(record => record.id === args.id).contentId, base64: state.content[args.id] };
    if (command === 'save_document_content') {
      if (state.failSaves) throw new Error('Disk full');
      if (state.holdSaves) { state.saveStarted = true; await new Promise(resolve => { window.releaseLatexSave = resolve; }); }
      const record = state.records.find(record => record.id === args.id);
      if (record.contentId !== args.expectedContentId) throw new Error('STALE_DOCUMENT_CONTENT');
      record.contentId = 'v' + ++state.saves; state.content[record.id] = args.bytesBase64; persist(); return structuredClone(record);
    }
    if (command === 'publish_document') return structuredClone(state.records.find(record => record.id === args.id));
    if (command === 'rename_document') { state.records.find(record => record.id === args.id).name = args.name; persist(); }
    return [];
  } } });
}
export async function newLatex(page, url) {
  await page.addInitScript(latexApp);
  await page.goto(url + '/files?module=module');
  await page.getByRole('button', { name: 'New LaTeX document', exact: true }).click();
  await page.locator('.cm-content').waitFor();
}
