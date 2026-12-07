// Same redaction the operations dashboard applies to queue/browser errors. Error strings can
// carry a request URL; the Admin Console must never become a way to read a token or proxy
// password from one.
export const redactOperationalMessage = (value: string | null | undefined) => (value || '')
  .replace(/(bearer\s+)[^\s]+/gi, '$1[redacted]')
  .replace(/([?&](?:access_token|token|password|secret|key)=)[^&\s]+/gi, '$1[redacted]')
  .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[redacted]@');
