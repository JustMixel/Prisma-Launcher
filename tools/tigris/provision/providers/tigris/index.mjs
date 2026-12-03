/**
 * Tigris provision provider interface.
 *
 * capabilities() -> { signup, verifyEmail, ensureOrg, ensureBucket, ensureAccessKey }
 * signup(ctx, identity) -> { status }
 * verifyEmail(ctx, { verificationUrl }) -> { status }
 * ensureOrg(ctx, identity) -> { orgSlug }
 * ensureBucket(ctx, { orgSlug, bucket }) -> { created, private }
 * ensureAccessKey(ctx, { orgSlug, bucket, keyName }) -> { accessKeyId, secretRef }
 * classifyError(error) -> string error code
 */
export function assertTigrisProvider(provider) {
  for (const key of ["name", "capabilities", "ensureBucket", "ensureAccessKey"]) {
    if (!provider || typeof provider[key] === "undefined") {
      throw new Error(`tigris provider inválido: falta ${key}`);
    }
  }
  return provider;
}
