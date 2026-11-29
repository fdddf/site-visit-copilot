import { hashToken, newToken, type Actor } from "./auth.js";
import { json, type Db } from "./db.js";
import { DomainError } from "./errors.js";

/** visits:read — look at visits. visits:create — create them (business systems). drafts:create — suggest follow-ups (AI assistants). */
export const SCOPES = ["visits:read", "visits:create", "drafts:create"] as const;
export type Scope = (typeof SCOPES)[number];
export type Integration = { actor: Actor; scopes: Scope[]; tokenId: string };

export async function createApiToken(db: Db, actor: Actor, name: string, scopes: Scope[]): Promise<string> {
  const token = `svc_${newToken()}`;
  await db.query("INSERT INTO api_tokens (org_id, name, token_hash, scopes, created_by) VALUES ($1, $2, $3, $4, $5)", [
    actor.orgId, name, hashToken(token), json(scopes), actor.userId,
  ]);
  return token;
}

/** A token belongs to one company, can only do what its scopes say, and can never approve or send anything. */
export async function integration(db: Db, authorization: string | undefined): Promise<Integration> {
  const token = authorization?.match(/^Bearer (svc_\S+)$/)?.[1];
  const [row] = token
    ? await db.query<{ id: string; org_id: string; name: string; scopes: Scope[] }>(
        "UPDATE api_tokens SET last_used_at = now() WHERE token_hash = $1 AND revoked_at IS NULL RETURNING id, org_id, name, scopes", [hashToken(token)],
      )
    : [];
  if (!row) throw new DomainError(401, "The API token is missing, wrong or revoked");
  return { tokenId: row.id, scopes: row.scopes, actor: { userId: "", orgId: row.org_id, name: row.name, role: "integration" } };
}

export function requireScope(i: Integration, scope: Scope) {
  if (!i.scopes.includes(scope)) throw new DomainError(403, `This token needs the "${scope}" permission`);
}
