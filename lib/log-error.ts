/** Database errors carry every query parameter, including message bodies. */
export function describeError(error: unknown) {
  if (!(error instanceof Error)) return { name: "UnknownError" };
  const cause = error.cause as { code?: unknown; message?: unknown } | undefined;
  const isQuery = "query" in error || "params" in error;
  return {
    name: error.name,
    code: (error as { code?: unknown }).code ?? cause?.code,
    message: isQuery ? "Database query failed" : error.message,
  };
}
