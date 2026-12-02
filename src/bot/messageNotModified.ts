const BAD_REQUEST_ERROR_CODE = 400;
const NOT_MODIFIED_MARKER = "message is not modified";

function readField(value: unknown, field: string): unknown {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }

  return Reflect.get(value, field);
}

function isMessageNotModifiedError(error: unknown): boolean {
  const response = readField(error, "response");
  const description = readField(response, "description");

  return (
    readField(response, "error_code") === BAD_REQUEST_ERROR_CODE &&
    typeof description === "string" &&
    description.includes(NOT_MODIFIED_MARKER)
  );
}

export { isMessageNotModifiedError };
