# Roles And Permissions

## Purpose

Record the current supported role model for the application. The token/project contract is
owned by `docs/design/project-registry-and-access-design.md`; this file is the short normative
summary.

## Roles

- **Operator**: holds an admin-scoped token; registers projects, mints and revokes tokens, and
  rules approval workitems.
- **Reader / agent**: holds a scoped token (`search`, `deepsearch`, `graph`, `domain`); queries
  only the projects allowed by its token allowlist and the registry access policy.
- **Legacy token holder**: the single `server.auth-token` (or environment token) with full
  access, kept for compatibility.

## Permissions

- Token scopes gate operations: each `/v1/*` and `/r/*` operation requires its scope; `admin`
  gates `/admin/api/*` and overrides project access.
- A token's project allowlist restricts which projects it may name (empty = unrestricted); the
  registry access policy (`allow | deny | require-approval`, readers, departments) applies on top.
- Tokens are stored hashed, may expire, and may be revoked; expired or revoked tokens are
  rejected as unauthenticated.

## Visibility Rules

- A request names exactly one project and never widens into another project's index.
- Visibility is checked before retrieval; a denied request makes no index call.
- `require-approval` records a workitem and refuses the request until an operator rules.

## Action Restrictions

- Project, user and token management requires an admin-scoped token.
- A non-loopback bind requires configured authentication.

## Approval Or Audit Requirements

- Approval rulings are YAML workitems under the project corpus `workitems/` directory.
- Minting a token returns the plaintext once; only its hash is persisted.
