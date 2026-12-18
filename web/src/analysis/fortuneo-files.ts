// Fortuneo writes its exports in Windows-1252: read as UTF-8 when it is valid UTF-8, as the bank's encoding otherwise.
export function decodeStatement(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
