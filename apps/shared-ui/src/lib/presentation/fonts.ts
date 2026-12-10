import { defineFontResolver } from '@pptx-editor.dev/core/layout';

/** Corbel is not bundled by macOS or the engine; use the bundled Carlito fallback rather than an arbitrary face. */
export const presentationFonts = defineFontResolver(async request => {
  if (!request.families.some(family => family.toLowerCase() === 'corbel')) return {};
  const { loadDefaultFonts } = await import('@docx-editor.dev/fonts');
  const fallback = await loadDefaultFonts({ families: ['Calibri'], signal: request.signal });
  return {
    sources: fallback.sources,
    substitutions: fallback.substitutions.map(substitution => ({
      ...substitution, from: { ...substitution.from, family: 'Corbel' },
    })),
  };
});
