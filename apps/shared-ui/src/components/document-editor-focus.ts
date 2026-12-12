import { createContext } from 'react';

export const DocumentEditorFocus = createContext<() => HTMLElement | false>(() => false);
