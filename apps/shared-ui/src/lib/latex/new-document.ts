const newlyCreated = new Set<string>();
export const markNewLatexDocument = (id: string) => { newlyCreated.add(id); };
export const isNewLatexDocument = (id: string) => newlyCreated.has(id);
export const openedNewLatexDocument = (id: string) => { newlyCreated.delete(id); };
