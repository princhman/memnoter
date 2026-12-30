// Calls Linear's API. Free of SvelteKit imports, so Durable Objects can use it.
import { ClientError, GraphQLClient } from "graphql-request";
import type { TypedDocumentNode } from "@graphql-typed-document-node/core";

/** Carries no variables or response text: those hold people's messages and emails. */
export class LinearError extends Error {
  constructor(
    readonly operation: string,
    readonly status: number | null,
    readonly codes: string[],
  ) {
    super(`Linear ${operation} failed (${status ?? "network"}${codes.length ? ` ${codes.join(",")}` : ""})`);
    this.name = "LinearError";
  }

  get rateLimited() {
    return this.status === 429 || this.codes.includes("RATELIMITED");
  }

  /** Linear did not answer properly, so trying something else now is pointless. */
  get unavailable() {
    return this.status === null || this.status >= 500 || this.rateLimited;
  }
}

export type Linear = <Result, Variables>(
  document: TypedDocumentNode<Result, Variables>,
  variables: Variables,
) => Promise<Result>;

export function requester(accessToken: string, apiUrl: string): Linear {
  const client = new GraphQLClient(apiUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return async (document, variables) => {
    const operation = (document.definitions[0] as { name?: { value: string } }).name?.value ?? "request";
    try {
      return await client.request({
        document: document as TypedDocumentNode<any, any>,
        variables: variables as object,
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      if (error instanceof ClientError) {
        const codes = (error.response.errors ?? []).map((e) => String(e.extensions?.code ?? "ERROR"));
        throw new LinearError(operation, error.response.status, [...new Set(codes)]);
      }
      throw new LinearError(operation, null, []);
    }
  };
}
