const src = new URL('../../src/', import.meta.url);
export async function resolve(specifier, context, next) {
  const asset = specifier.endsWith('?url');
  if (asset) specifier = specifier.slice(0, -4);
  if (specifier.startsWith('@/')) specifier = new URL(`${specifier.slice(2)}${/\.[a-z]+$/.test(specifier) ? "" : ".ts"}`, src).href;
  if (specifier.startsWith(".") && !/\.[a-z]+$/.test(specifier)) specifier += ".ts";
  const resolved = await next(specifier, context);
  if (asset) return { url: 'data:text/javascript,' + encodeURIComponent(`export default ${JSON.stringify(resolved.url)};`), shortCircuit: true };
  return resolved;
}
