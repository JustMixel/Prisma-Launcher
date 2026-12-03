/**
 * Mailbox provider interface.
 * Implementations must not log secrets or email values.
 *
 * createInbox(ctx) -> { provider, address, tokenRef, passwordRef?, meta? }
 * waitForVerification(tokenRef, { timeoutMs, signal }, ctx) -> { verificationUrl, meta? }
 * checkAlive(tokenRef, ctx) -> boolean
 * rotate(tokenRef, ctx) -> { provider, address, tokenRef, passwordRef?, meta? }
 * classifyError(error) -> string error code from contracts.ERROR_CODES
 */
export function assertMailboxProvider(provider) {
  for (const key of ["name", "createInbox", "waitForVerification", "checkAlive"]) {
    if (!provider || typeof provider[key] === "undefined") {
      throw new Error(`mailbox provider inválido: falta ${key}`);
    }
  }
  return provider;
}
