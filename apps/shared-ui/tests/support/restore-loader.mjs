const root = new URL('../../src/', import.meta.url).href;
import ts from 'typescript';
export function resolve(specifier, context, next) {
  if (specifier.endsWith('/sync/manager.ts')) return next(specifier, context);
  if ((context.parentURL?.endsWith('/sync/manager.ts') || context.parentURL?.endsWith('/sync/apply-remote.ts'))) {
    const modules = {
      './apply-remote.ts': 'export const onRemote = () => {}; export const applyRemoteChanges = () => {}; export const invalidateRemoteCollections = async () => {}; export const onFileStored = () => {}; export const scheduleReindex = () => {}; export const waitForRemoteReindex = async () => {}; export const cancelRemoteReindex = () => {}; export const drainRemoteReindex = async () => {};',
      './engine': `import { createSyncEngine as real } from '${root}lib/sync/engine.ts'; export const createSyncEngine = (...args) => globalThis.syncFixture.engine ? globalThis.syncFixture.engine(...args) : real(...args);`,
      './files': `import { createFileSync as real } from '${root}lib/sync/files.ts'; export const createFileSync = (...args) => globalThis.syncFixture.files ? globalThis.syncFixture.files(...args) : real(...args);`,
      './crypto': `import { importKey as real } from '${root}lib/sync/crypto.ts'; export const importKey = (...args) => globalThis.syncFixture.engine ? Promise.resolve({}) : real(...args);`,
      '@/lib/backend': 'export const call = (...a) => globalThis.syncFixture.call(...a); export const listen = async () => () => {}; export const isWebHost = () => false;',
      '@/lib/write-lifecycle': 'export const exclusiveWrite = async fn => fn(); export const assertWritable = () => {};',
      '@/lib/saves': 'export const saveQueue = { clear() {}, flush: async () => true, isSuspended: () => false };',
      '@/lib/content': 'export const acknowledgeContent = () => {}; export const appendSavedUpdate = () => {}; export const contentKey = id => ["content",id]; export const patchContent = () => {};',
      '@/lib/note-index': 'export const refreshDerived = async () => {};',
      '@/lib/modules': 'export const modulesCache = { invalidate() {}, remove() {} };',
      '@/lib/card-sync': 'export const dueCountsKey = []; export const isModuleOpen = () => false;',
      '@/lib/card-backfill': 'export const reindexStoredCards = async () => {};',
      '@/lib/query-client': 'export const queryClient = { invalidateQueries() {} };',
      '@/lib/use-documents': 'export const documentOwnershipMovesKey = ["document-ownership-moves"];',
      '@/lib/search-index': 'export const indexStoredNote = async () => {};',
      '@/lib/store': 'export const forgetModule = () => {};',
      './file-requests': 'export const setSyncedFileHandler = fn => globalThis.requestFile = fn; export const syncedFileArrived = () => {};',
    };
    const module = modules[specifier] ?? modules[specifier.replace(/\.ts$/, "")];
    if (module) return { url: 'data:text/javascript,' + encodeURIComponent(module), shortCircuit: true };
    if (specifier === './protocol') return next(root + 'lib/sync/protocol.ts', context);
  }
  if (specifier === '@/lib/backend') return { url: 'data:text/javascript,' + encodeURIComponent('export const call = (...a) => globalThis.syncFixture.call(...a); export const isWebHost = () => false;'), shortCircuit: true };
  if (context.parentURL?.includes('/lib/sync/') && specifier.startsWith('./') && !/\.(ts|json)$/.test(specifier)) {
    return next(new URL(specifier + '.ts', context.parentURL).href, context);
  }
  return next(specifier, context);
}
export async function load(url, context, next) {
  const result = await next(url, context);
  if (url.endsWith('.ts')) return { ...result, format: 'module', source: ts.transpileModule(result.source.toString().replaceAll('import.meta.env.', '({}).'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText };
  return result;
}
