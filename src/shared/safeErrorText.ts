const MAX_ERROR_TEXT_LENGTH = 200;
const CONNECTION_STRING_PATTERN = /postgres(ql)?:\/\/\S+/gi;

function toSafeErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);

  return text.replace(CONNECTION_STRING_PATTERN, "postgres://***").slice(0, MAX_ERROR_TEXT_LENGTH);
}

export { toSafeErrorText };
