export function explainSipStatus(code: number, reason?: string): string {
  switch (code) {
    case 401:
      return "Auth failed (401). Check the password and authorization ID.";
    case 403:
      return "Forbidden (403). The server rejected this account.";
    case 404:
      return "Not found (404). Check the username and domain.";
    case 407:
      return "Proxy authentication required (407).";
    case 408:
      return "Request timeout (408). The server did not respond.";
    case 480:
      return "Temporarily unavailable (480).";
    case 486:
      return "Busy (486).";
    case 487:
      return "Request terminated (487).";
    case 488:
      return "Not acceptable (488). The codec or media offer was rejected.";
    case 503:
      return "Service unavailable (503).";
    default:
      return reason ? `${code} ${reason}` : `SIP ${code}`;
  }
}

export function isAuthFailure(code: number): boolean {
  return code === 401 || code === 403 || code === 407;
}
