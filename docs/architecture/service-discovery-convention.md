# Service Discovery Convention

> Cross-service convention for self-description and capability discovery. Every nop service that exposes a network API follows it, so a caller that has learned it once can operate any service without prior knowledge. Per-service implementation and wire details live in each service's owner doc, which links here.

## Principle: One Declaration, Many Projections

Every endpoint fact (path, method, auth scope, limits, usage, example) is declared in exactly one place in the service code — a route/action registry or an equivalent single operation catalog. The discovery documents are projections of that single source. A second hand-maintained list of endpoints, formats or examples is a defect.

## Required Discovery Endpoints

Each service exposes exactly three public, read-only, unauthenticated discovery endpoints:

| Endpoint | Content |
| --- | --- |
| `GET /` | Banner: `service`, `version`, `description`, `links` to `health`, `capabilities`, `openapi` |
| `GET /v1/capabilities` | Capability document (below): the human/agent-readable "help" — endpoints with one-line usage and a minimal executable example per endpoint, plus accepted formats, limits, auth schemes, state machines |
| `GET /openapi.json` | OpenAPI 3.1 document projected from the same source: every route exactly once, request content types, error responses referencing the closed code set |

`capabilities` and `openapi` are two representations of one registry, not two catalogs. `capabilities` optimizes for an agent reading one document and immediately calling correctly; `openapi.json` exists for standard toolchains. No third self-description endpoint is permitted; a bespoke catalog route (per-service ad-hoc shape) is deprecated on sight and replaced by the capabilities document.

## Capability Document Shape

The public skeleton is fixed across services; service-specific sections (formats, job states, libraries, …) are allowed after it. Field names of the skeleton do not drift.

```json
{
  "service": "<name>",
  "version": "<semver>",
  "apiVersion": "v1",
  "description": "<one line>",
  "auth": { "required": false, "schemes": [], "scopes": [] },
  "limits": {},
  "endpoints": [
    {
      "method": "POST",
      "path": "/v1/…",
      "summary": "<one line>",
      "usage": "<one line: when to call this and what it returns>",
      "example": { "method": "POST", "path": "/v1/…", "headers": {}, "body": {} },
      "params": { "<name>": "<meaning (type, default)>" }
    }
  ],
  "links": { "health": "/health", "openapi": "/openapi.json" }
}
```

Rules:

- `usage` is one line stating when to call the endpoint and what comes back; `example` is a complete, executable request (method, path, minimal legal headers/body) with no placeholder values other than the host.
- Discovery endpoints never require auth (`scope: null`); the auth gate, where present, is consulted for every other route and fails closed.
- A capability document must be servable even when dependency probes fail; degraded dependency status is reported inside the document, never by refusing discovery.
- Added fields are additive; clients ignore unknown fields. Removing or renaming skeleton fields is a breaking `apiVersion` change.

## Deprecation

A nonconforming self-description route is kept during a deprecation window: its response carries a deprecation marker, the successor path (`/v1/capabilities`) and the removal deadline. After the window it is removed. The window default is 90 days from the deprecation declaration, overridable by the service owner doc with a stated reason.

## Consistency Testing

Each service ships a test asserting the single source, the capabilities projection and the OpenAPI projection agree (route set, auth scopes, limits, usage/example presence). A projection that can silently diverge from the declaration is treated as a second list and fails the gate.
