type WorkerScope<Response> = {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: Response, options?: { transfer: Transferable[] }): void;
  close(): void;
};

// Each format supplies its own receiver. The transport never loads a serializer.
export function installDocumentSaveWorker<Request, Response>(
  scope: WorkerScope<Response>,
  receive: Promise<(request: Request) => Promise<void>>,
  failed: (error: unknown) => Response,
) {
  let queue = Promise.resolve();
  scope.onmessage = (event: MessageEvent<Request>) => {
    queue = queue.then(async () => (await receive)(event.data)).catch(error => {
      scope.postMessage(failed(error));
      scope.close();
    });
  };
}
