declare module "xzwasm" {
  export const XzReadableStream: (new (compressed: ReadableStream<Uint8Array>) => ReadableStream<Uint8Array>) | undefined;
  const xzwasm: { XzReadableStream?: new (compressed: ReadableStream<Uint8Array>) => ReadableStream<Uint8Array> } | undefined;
  export default xzwasm;
}
