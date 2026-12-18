# Roles And Permissions

## Purpose

Record the current supported role model for the application. The accounts, session and
token contract is owned by `docs/design/project-registry-and-access-design.md`; this file
is the short normative summary.

## Roles

- **Admin**: a user holding the `admin` role (or a config token with the `admin` scope).
  Manages users, role grants and password resets.
- **Authenticated user**: any user with a valid `NopAuthSession`. Receives the base scopes
  `search`, `deepsearch`, `graph`, `domain`; the `admin` role adds `admin`.
- **Config token holder**: the single `server.auth-token` keeps full access and
  `server.auth-tokens` entries keep their explicit scopes (operator bootstrap).

## Permissions

- Session scopes derive from roles on every request: base scopes for every authenticated
  principal, `admin` only for the `admin` role.
- `/r/LoginApi__*` is public (each operation validates its own token argument).
  `NopAuthUser__*` management requires `admin`, except `__get` (self or admin) and
  `__changeSelfPassword` (the caller's own session).
- A session is valid only while not logged out, not expired, and its user is active, not
  logically deleted and not expired.
- `changeSelfPassword` clears the user's other sessions and keeps the current one;
  `resetUserPassword` clears all of them.

## Visibility Rules

- A request names exactly one project and never widens into another project's index.
- Visibility is checked before retrieval; a denied request makes no index call.
- `require-approval` records a workitem and refuses the request until an operator rules.

## Action Restrictions

- User, role-grant and password-reset management requires the `admin` scope.
- A non-loopback bind requires configured authentication.

## Approval Or Audit Requirements

- Approval rulings are YAML workitems under the project corpus `workitems/` directory.
- Session rows are retained as Nop session logs after logout; tokens are stored hashed
  and never returned outside `LoginResult`.
