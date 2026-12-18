# Roles And Permissions

## Purpose

Record the current supported role model for the application. The accounts, session and
token contract is owned by `docs/design/library-registry-and-access-design.md`; this file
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
- `NopKmsLibrary__*`, `NopKmsLibraryMember__*` and `NopKmsApiToken__*` management requires
  `admin`.
- A machine token (`NopKmsApiToken`) authenticates with the scopes of its recorded role
  ids, exactly like a user session; a user-owned token also requires the owner's account
  to be active, not logically deleted and not expired.
- A session is valid only while not logged out, not expired, and its user is active, not
  logically deleted and not expired.
- `changeSelfPassword` clears the user's other sessions and keeps the current one;
  `resetUserPassword` clears all of them.

## Visibility Rules

- A request names exactly one library and never widens into another library's index.
- Visibility is checked before retrieval; a denied request makes no index call.
- A library with a `NopKmsLibrary` row resolves access as: `status=0` denies everyone
  (including admin) → `admin` allows → a `NopKmsLibraryMember` row gives its
  `accessLevel` → YAML `readers`/`departments` allow → the library's `accessDefault`.
  A library without a row keeps the YAML registry's `access` policy (readers,
  departments, default).
- `deny` and `require-approval` both refuse with `nop.err.auth.no-permission`;
  `require-approval` also records one stable-key workitem. A `require-approval` ruling
  on the YAML-only path keeps the `nop.err.kq.policy.*` codes.

## Action Restrictions

- User, role-grant, password-reset, library, membership and machine-token management
  requires the `admin` scope.
- A non-loopback bind requires configured authentication.

## Approval Or Audit Requirements

- Approval rulings are YAML workitems under the library corpus `workitems/` directory.
- Session rows are retained as Nop session logs after logout; session and machine tokens
  are stored hashed and never returned outside `LoginResult` / `NopKmsApiToken__mint`.
