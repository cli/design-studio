import { createHash } from "node:crypto";

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
  return value;
}

// Bind a canned reply to the request that was actually checked, including the
// selected GraphQL document. The digest contains no fixture body or credentials.
export function requestSignature(r) {
  const params = new URLSearchParams(r.raw_query);
  params.sort(); // Preserve repeated values and their order.
  return createHash("sha256").update(JSON.stringify([
    r.method, r.host, r.path, [...params], r.graphql?.kind, r.graphql?.operation,
    r.graphql?.query, sorted(r.graphql?.variables), r.body,
  ])).digest("hex");
}
