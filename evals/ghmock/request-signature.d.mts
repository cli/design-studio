export function requestSignature(request: {
  method: string; host: string; path?: string; raw_query?: string; body?: string;
  graphql?: { kind: string; operation?: string; query: string; variables?: Record<string, unknown> };
}): string;
