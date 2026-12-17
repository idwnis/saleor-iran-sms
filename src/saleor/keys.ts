/** Everything Saleor signs is checked here: webhooks, and the tokens of staff members. */
import { createRemoteJWKSet, flattenedVerify, type JWTVerifyGetKey, jwtVerify } from "jose";

export const saleorKeys = (saleorApiUrl: string): JWTVerifyGetKey =>
  createRemoteJWKSet(new URL("/.well-known/jwks.json", saleorApiUrl), { cooldownDuration: 5_000, timeoutDuration: 5_000 });

export async function isSignedBySaleor(keys: JWTVerifyGetKey, body: string, signature: string | undefined) {
  const [header, , proof] = signature?.split(".") ?? [];
  if (!header || !proof) return false;
  try {
    const jws = { protected: header, payload: new TextEncoder().encode(body), signature: proof };
    await flattenedVerify(jws, keys as Parameters<typeof flattenedVerify>[1], { algorithms: ["RS256"] });
    return true;
  } catch {
    return false;
  }
}

export type StaffCheck = "ok" | "signed_out" | "not_allowed";

/** The dashboard gives its pages a short-lived token for this app and the signed-in staff member. */
export async function checkStaff(
  keys: JWTVerifyGetKey,
  token: string,
  appId: string,
  permission = "MANAGE_ORDERS",
): Promise<StaffCheck> {
  try {
    const { payload } = await jwtVerify(token, keys, { algorithms: ["RS256"], requiredClaims: ["exp"] });
    if (payload.app !== appId || payload.type !== "thirdparty") return "signed_out";
    const permissions = Array.isArray(payload.user_permissions) ? payload.user_permissions : [];
    return permissions.includes(permission) ? "ok" : "not_allowed";
  } catch {
    return "signed_out";
  }
}
