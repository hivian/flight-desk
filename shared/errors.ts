// The text of a failure, whatever was thrown.
export const messageOf = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure));
