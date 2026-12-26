// src/traceability-schemas.ts — in/out schemas of the traceability MCP tools.
//
// Formerly derived from the hand-built legacy OpenAPI document (src/openapi.ts,
// removed with GET /v1/openapi.json). The legacy document fragments these schemas
// were derived from are inlined verbatim below (TRACEABILITY_OP_PARAMETERS,
// TRACEABILITY_RESPONSE_COMPONENTS); the derive() mapping (parameters become flat
// tool arguments, `id` renamed `requirementId`, the response component becomes
// outputSchema, an optional `@selection` projection argument added) is kept
// unchanged so the produced schema bytes are identical — the golden fixture
// tests/fixtures/traceability-tool-schemas.json is the byte-equality gate.

const TRACEABILITY_OP_PARAMETERS: Record<string, any[]> = {
  "/v1/traceability/requirement": [
    {
      "name": "requirementId",
      "in": "query",
      "schema": {
        "type": "string"
      },
      "description": "knowledge-object requirement version id (ko_) — exclusive with requirementKey"
    },
    {
      "name": "requirementKey",
      "in": "query",
      "schema": {
        "type": "string"
      },
      "description": "logical key <authority>:<key> resolved to the accepted version — exclusive with requirementId"
    }
  ],
  "/v1/traceability/gaps": [
    {
      "name": "kind",
      "in": "query",
      "schema": {
        "type": "string",
        "enum": [
          "unimplemented",
          "untested",
          "unresolved-link",
          "degraded-anchor"
        ]
      },
      "description": "gap-kind filter (closed union; unknown values are a 400 with allowed)"
    }
  ],
  "/v1/traceability/symbol/{ref}": [
    {
      "name": "ref",
      "in": "path",
      "required": true,
      "schema": {
        "type": "string"
      },
      "description": "anchor ref or ko id, URL-encoded"
    }
  ],
  "/v1/traceability/impact": [
    {
      "name": "refs",
      "in": "query",
      "required": true,
      "schema": {
        "type": "array",
        "items": {
          "type": "string"
        },
        "minItems": 1
      },
      "style": "form",
      "explode": true,
      "description": "anchor refs to analyze, each nop-code:<symbolId> or vfs:<path>, repeated query parameters, percent-encoded per ref"
    },
    {
      "name": "depth",
      "in": "query",
      "schema": {
        "type": "integer",
        "minimum": 1,
        "maximum": 3
      },
      "description": "reverse depends-on expansion depth, default 1"
    }
  ],
  "/v1/knowledge/derived": [
    {
      "name": "epistemic",
      "in": "query",
      "schema": {
        "type": "string"
      },
      "description": "epistemic class filter: proved|measured|heuristic|judged"
    },
    {
      "name": "channel",
      "in": "query",
      "schema": {
        "type": "string"
      },
      "description": "report channel filter: checks|facts|signals|judgments"
    },
    {
      "name": "kind",
      "in": "query",
      "schema": {
        "type": "string"
      },
      "description": "entry kind filter (facts/signals)"
    },
    {
      "name": "subject",
      "in": "query",
      "schema": {
        "type": "string"
      },
      "description": "entry subject filter"
    },
    {
      "name": "scope",
      "in": "query",
      "schema": {
        "type": "string"
      },
      "description": "entry scope filter"
    }
  ]
};

const TRACEABILITY_RESPONSE_COMPONENTS: Record<string, unknown> = {
  "TraceabilityResponse": {
    "type": "object",
    "required": [
      "requirementId",
      "versionState",
      "chain",
      "gaps",
      "coverage",
      "fingerprintState",
      "verification",
      "confirmation",
      "reviewState"
    ],
    "properties": {
      "requirementId": {
        "type": "string"
      },
      "requirementKey": {
        "type": "string",
        "description": "the resolved logical key (T1)"
      },
      "versionState": {
        "type": "string",
        "enum": [
          "current",
          "historical",
          "unaccepted",
          "conflict",
          "unversioned"
        ],
        "description": "exhaustive per-object version state (requirements-traceability §2.2)"
      },
      "chain": {
        "type": "array",
        "items": {
          "type": "object",
          "required": [
            "leg",
            "direction",
            "to",
            "resolved",
            "evidenceRefs"
          ],
          "properties": {
            "leg": {
              "type": "string"
            },
            "direction": {
              "type": "string",
              "enum": [
                "outgoing",
                "incoming",
                "stored-anchor"
              ]
            },
            "fromId": {
              "type": "string"
            },
            "to": {
              "type": "string"
            },
            "resolved": {
              "type": "boolean"
            },
            "anchor": {
              "type": "object"
            },
            "evidenceRefs": {
              "type": "array",
              "items": {
                "type": "string"
              },
              "description": "ALL distinct evidence blobRefs of the leg (T7) — UTF-8 sorted, deduped, [] when none"
            },
            "evidence": {
              "type": "string",
              "description": "the evidenceRefs[0] projection kept for legacy consumers"
            }
          }
        }
      },
      "gaps": {
        "type": "array",
        "items": {
          "type": "object",
          "required": [
            "kind",
            "leg",
            "expectedTarget",
            "reason"
          ],
          "properties": {
            "kind": {
              "type": "string",
              "enum": [
                "unimplemented",
                "untested",
                "unresolved-link",
                "degraded-anchor"
              ]
            },
            "leg": {
              "type": "string"
            },
            "expectedTarget": {
              "type": "string"
            },
            "reason": {
              "type": "string"
            },
            "ref": {
              "type": "string"
            }
          }
        }
      },
      "coverage": {
        "type": "object",
        "required": [
          "implemented",
          "verified"
        ],
        "properties": {
          "implemented": {
            "type": "boolean"
          },
          "verified": {
            "type": "boolean"
          }
        }
      },
      "fingerprintState": {
        "type": "string",
        "enum": [
          "absent",
          "matched",
          "stale"
        ]
      },
      "acceptanceRefs": {
        "type": "array",
        "description": "T6 declared acceptance denominator (requirement-acceptance-v1 sidecar): [{ref, verification ∈ automated|manual}], UTF-8 sorted. Absent when the requirement declares no sidecar — no denominator is faked.",
        "items": {
          "type": "object",
          "required": [
            "ref",
            "verification"
          ],
          "properties": {
            "ref": {
              "type": "string"
            },
            "verification": {
              "type": "string",
              "enum": [
                "automated",
                "manual"
              ]
            }
          }
        }
      },
      "verification": {
        "type": "object",
        "required": [
          "tests",
          "outcomes"
        ],
        "properties": {
          "tests": {
            "type": "array",
            "description": "test-result objects with a RESOLVED verifies link to the queried requirement, deduped by objectId (multiple verifies links from one object appear once; link evidence lives in the chain-leg evidenceRefs), UTF-8 sorted. v1 objects carry their normalized fields; legacy (non-v1) objects map honestly to {outcome:\"unknown\", acs:[], rawEvidence: bodyHash} — the body blob hash.",
            "items": {
              "type": "object",
              "required": [
                "objectId",
                "outcome",
                "acs",
                "rawEvidence"
              ],
              "properties": {
                "objectId": {
                  "type": "string"
                },
                "outcome": {
                  "type": "string",
                  "enum": [
                    "passed",
                    "failed",
                    "skipped",
                    "unknown"
                  ]
                },
                "acs": {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                },
                "rawEvidence": {
                  "type": "string",
                  "description": "v1: blobRef of the raw result-file bytes; legacy: the body blob hash"
                }
              }
            }
          },
          "outcomes": {
            "type": "object",
            "description": "counts over tests[] — the closed four-key outcome histogram",
            "required": [
              "passed",
              "failed",
              "skipped",
              "unknown"
            ],
            "properties": {
              "passed": {
                "type": "integer"
              },
              "failed": {
                "type": "integer"
              },
              "skipped": {
                "type": "integer"
              },
              "unknown": {
                "type": "integer"
              }
            }
          }
        },
        "description": "T2 normalized test facts (requirements-traceability §5.2): read THIS for outcomes — coverage.verified never means tests passed"
      },
      "confirmation": {
        "type": "object",
        "description": "T3 human-confirmation summary (requirements-traceability §5.3(5)), derived at query time from stored confirmation-v1 objects — no second status surface; coverage.verified is never interpreted as confirmation",
        "required": [
          "targetRequirementId",
          "state",
          "confirmedRefs",
          "unconfirmedRefs",
          "conflicts",
          "latest"
        ],
        "properties": {
          "targetRequirementId": {
            "type": "string"
          },
          "requirementKey": {
            "type": "string",
            "description": "the resolved logical key (T1)"
          },
          "state": {
            "type": "string",
            "enum": [
              "confirmed",
              "partial",
              "unconfirmed",
              "conflict"
            ],
            "description": "conflict takes priority over the other states"
          },
          "confirmedRefs": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "unconfirmedRefs": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "conflicts": {
            "type": "array",
            "description": "same-scope same-observedAt different-verdict ties (never auto-resolved)",
            "items": {
              "type": "object",
              "required": [
                "scope",
                "confirmations"
              ],
              "properties": {
                "scope": {
                  "type": "string"
                },
                "confirmations": {
                  "type": "array",
                  "items": {
                    "type": "object",
                    "required": [
                      "objectId",
                      "verdict",
                      "observedAt"
                    ],
                    "properties": {
                      "objectId": {
                        "type": "string"
                      },
                      "verdict": {
                        "type": "string",
                        "enum": [
                          "confirm",
                          "reject",
                          "revoke"
                        ]
                      },
                      "observedAt": {
                        "type": "string"
                      }
                    }
                  }
                }
              }
            }
          },
          "latest": {
            "type": "array",
            "description": "accepted, non-superseded records of this target version, (observedAt, objectId) ascending",
            "items": {
              "type": "object",
              "required": [
                "objectId",
                "actor",
                "verdict",
                "acRefs",
                "observedAt",
                "rationale",
                "evidence"
              ],
              "properties": {
                "objectId": {
                  "type": "string"
                },
                "actor": {
                  "type": "string"
                },
                "verdict": {
                  "type": "string",
                  "enum": [
                    "confirm",
                    "reject",
                    "revoke"
                  ]
                },
                "acRefs": {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                },
                "observedAt": {
                  "type": "string"
                },
                "rationale": {
                  "type": "string"
                },
                "evidence": {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                }
              }
            }
          }
        }
      },
      "reviewState": {
        "type": "string",
        "enum": [
          "current",
          "pending-review",
          "unconfirmed",
          "conflict"
        ],
        "description": "T3 (requirements-traceability §5.3(4)): current = unique accepted vertex + confirmed; pending-review = current vertex missing scopes a supersedes-reachable earlier version once had confirmed"
      }
    }
  },
  "TraceabilityGapsResponse": {
    "type": "object",
    "required": [
      "requirements",
      "total",
      "kinds",
      "conflicts",
      "unresolvedKeys"
    ],
    "properties": {
      "requirements": {
        "type": "array",
        "items": {
          "type": "object",
          "required": [
            "requirementId",
            "versionState",
            "coverage",
            "gaps",
            "fingerprintState",
            "reviewState",
            "confirmationState"
          ],
          "properties": {
            "requirementId": {
              "type": "string"
            },
            "requirementKey": {
              "type": "string",
              "description": "the row logical key (T1)"
            },
            "versionState": {
              "type": "string",
              "enum": [
                "current",
                "historical",
                "unaccepted",
                "conflict",
                "unversioned"
              ]
            },
            "coverage": {
              "type": "object",
              "required": [
                "implemented",
                "verified"
              ],
              "properties": {
                "implemented": {
                  "type": "boolean"
                },
                "verified": {
                  "type": "boolean"
                }
              }
            },
            "gaps": {
              "type": "array",
              "items": {
                "type": "object",
                "required": [
                  "kind",
                  "leg",
                  "expectedTarget",
                  "reason"
                ],
                "properties": {
                  "kind": {
                    "type": "string",
                    "enum": [
                      "unimplemented",
                      "untested",
                      "unresolved-link",
                      "degraded-anchor"
                    ]
                  },
                  "leg": {
                    "type": "string"
                  },
                  "expectedTarget": {
                    "type": "string"
                  },
                  "reason": {
                    "type": "string"
                  },
                  "ref": {
                    "type": "string"
                  }
                }
              }
            },
            "fingerprintState": {
              "type": "string"
            },
            "reviewState": {
              "type": "string",
              "enum": [
                "current",
                "pending-review",
                "unconfirmed",
                "conflict"
              ],
              "description": "T3 derived per requirements-traceability §5.3(4)"
            },
            "confirmationState": {
              "type": "string",
              "enum": [
                "confirmed",
                "partial",
                "unconfirmed",
                "conflict"
              ],
              "description": "equals the row requirement confirmation.state (T3 §5.3(5))"
            }
          }
        }
      },
      "total": {
        "type": "integer"
      },
      "conflicts": {
        "type": "array",
        "description": "ambiguous logical keys — never resolved by a capture-time tiebreak",
        "items": {
          "type": "object",
          "required": [
            "logicalKey",
            "candidateIds",
            "reason"
          ],
          "properties": {
            "logicalKey": {
              "type": "string"
            },
            "candidateIds": {
              "type": "array",
              "items": {
                "type": "string"
              }
            },
            "reason": {
              "type": "string",
              "enum": [
                "multiple-accepted-vertices",
                "supersedes-cycle"
              ]
            }
          }
        }
      },
      "unresolvedKeys": {
        "type": "array",
        "items": {
          "type": "object",
          "required": [
            "logicalKey",
            "state",
            "objectIds"
          ],
          "properties": {
            "logicalKey": {
              "type": "string"
            },
            "state": {
              "type": "string",
              "enum": [
                "no-accepted-version"
              ]
            },
            "objectIds": {
              "type": "array",
              "items": {
                "type": "string"
              }
            }
          }
        }
      },
      "kinds": {
        "type": "array",
        "items": {
          "type": "string",
          "enum": [
            "unimplemented",
            "untested",
            "unresolved-link",
            "degraded-anchor"
          ]
        }
      }
    }
  },
  "SymbolTraceResponse": {
    "type": "object",
    "required": [
      "ref",
      "objects",
      "total",
      "fingerprintState",
      "gaps"
    ],
    "properties": {
      "ref": {
        "type": "string"
      },
      "objects": {
        "type": "array",
        "items": {
          "type": "object",
          "required": [
            "id",
            "type",
            "title",
            "leg",
            "direction",
            "resolved"
          ],
          "properties": {
            "id": {
              "type": "string"
            },
            "type": {
              "type": "string"
            },
            "title": {
              "type": "string"
            },
            "leg": {
              "type": "string"
            },
            "direction": {
              "type": "string"
            },
            "resolved": {
              "type": "boolean"
            },
            "anchorKind": {
              "type": "string",
              "description": "stored-anchor legs only: the anchor kind (code-symbol | resource-path | biz-method | orm-field)"
            },
            "anchorStatus": {
              "type": "string",
              "enum": [
                "matched",
                "degraded",
                "stale",
                "unresolved"
              ],
              "description": "stored-anchor legs only: the T8 resolution status"
            },
            "reason": {
              "type": "string",
              "description": "stored-anchor legs only: the truthful resolution reason"
            },
            "evidence": {
              "type": "string"
            }
          }
        }
      },
      "total": {
        "type": "integer"
      },
      "fingerprintState": {
        "type": "string"
      },
      "gaps": {
        "type": "array",
        "description": "ALWAYS present (T8): unresolved stored anchors produce unresolved-link gaps, degraded anchors produce degraded-anchor gaps; stale produces no gap; [] when none",
        "items": {
          "type": "object",
          "required": [
            "kind",
            "leg",
            "expectedTarget",
            "reason"
          ],
          "properties": {
            "kind": {
              "type": "string",
              "enum": [
                "unimplemented",
                "untested",
                "unresolved-link",
                "degraded-anchor"
              ]
            },
            "leg": {
              "type": "string"
            },
            "expectedTarget": {
              "type": "string"
            },
            "reason": {
              "type": "string"
            },
            "ref": {
              "type": "string"
            }
          }
        }
      }
    }
  },
  "ImpactAnalysisResponse": {
    "type": "object",
    "required": [
      "refs",
      "affectedRequirements",
      "dependentRequirements",
      "regressionTests",
      "gaps",
      "dependencyCycles",
      "fingerprintState",
      "truncated",
      "warnings"
    ],
    "properties": {
      "refs": {
        "type": "array",
        "description": "the input refs, deduped and UTF-8 sorted",
        "items": {
          "type": "string"
        }
      },
      "affectedRequirements": {
        "type": "array",
        "description": "requirements reached by the five traversal rules (stored anchor / implements → ref / implements → ko with anchor / affects via anchored object), deduped, UTF-8 sorted by requirementId; via entries sorted and deduped by (kind, ref, sourceObjectId)",
        "items": {
          "type": "object",
          "required": [
            "requirementId",
            "via"
          ],
          "properties": {
            "requirementId": {
              "type": "string"
            },
            "requirementKey": {
              "type": "string",
              "description": "the requirement logical key (T1)"
            },
            "via": {
              "type": "array",
              "items": {
                "type": "object",
                "required": [
                  "kind",
                  "ref"
                ],
                "properties": {
                  "kind": {
                    "type": "string",
                    "enum": [
                      "anchor",
                      "implements",
                      "affects"
                    ]
                  },
                  "ref": {
                    "type": "string"
                  },
                  "sourceObjectId": {
                    "type": "string",
                    "description": "the intermediate ko object (implements-to-ko and affects rules)"
                  }
                }
              }
            }
          }
        }
      },
      "dependentRequirements": {
        "type": "array",
        "description": "reverse resolved depends-on expansion from the affected set, to `depth` layers (affected = depth 0); minimal depth per node, viaRequirementId = the UTF-8-smallest parent at that depth",
        "items": {
          "type": "object",
          "required": [
            "requirementId",
            "viaRequirementId",
            "depth"
          ],
          "properties": {
            "requirementId": {
              "type": "string"
            },
            "requirementKey": {
              "type": "string",
              "description": "the requirement logical key (T1)"
            },
            "viaRequirementId": {
              "type": "string"
            },
            "depth": {
              "type": "integer",
              "minimum": 1,
              "maximum": 3
            }
          }
        }
      },
      "regressionTests": {
        "type": "array",
        "description": "T2-normalized test-results covering affected ∪ dependent requirements, deduped per objectId (a test covering several requirements names the UTF-8-smallest one), UTF-8 sorted",
        "items": {
          "type": "object",
          "required": [
            "objectId",
            "requirementId",
            "outcome",
            "acs",
            "rawEvidence"
          ],
          "properties": {
            "objectId": {
              "type": "string"
            },
            "requirementId": {
              "type": "string"
            },
            "outcome": {
              "type": "string",
              "enum": [
                "passed",
                "failed",
                "skipped",
                "unknown"
              ]
            },
            "acs": {
              "type": "array",
              "items": {
                "type": "string"
              }
            },
            "rawEvidence": {
              "type": "string"
            }
          }
        }
      },
      "gaps": {
        "type": "array",
        "description": "TraceabilityGap rows: format-legal refs with no match / unresolved or degraded anchors land here, never as parameter errors",
        "items": {
          "type": "object",
          "required": [
            "kind",
            "leg",
            "expectedTarget",
            "reason"
          ],
          "properties": {
            "kind": {
              "type": "string",
              "enum": [
                "unimplemented",
                "untested",
                "unresolved-link",
                "degraded-anchor"
              ]
            },
            "leg": {
              "type": "string"
            },
            "expectedTarget": {
              "type": "string"
            },
            "reason": {
              "type": "string"
            },
            "ref": {
              "type": "string"
            }
          }
        }
      },
      "dependencyCycles": {
        "type": "array",
        "description": "elementary depends-on cycles over the visited subgraph; ids UTF-8 sorted with the smallest first; the list is sorted by first element",
        "items": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "fingerprintState": {
        "type": "string",
        "enum": [
          "absent",
          "matched",
          "stale"
        ],
        "description": "aggregate over every anchor resolution consulted (stale > matched > absent)"
      },
      "truncated": {
        "type": "boolean",
        "description": "true when dependents remained unexpanded at the depth limit"
      },
      "warnings": {
        "type": "array",
        "description": "always contains code-graph-edges-may-be-incomplete; dependency-depth-truncated is added when truncated=true",
        "items": {
          "type": "string"
        }
      }
    }
  },
  "DerivedKnowledgeResponse": {
    "type": "object",
    "required": [
      "filters",
      "items",
      "counts",
      "malformed",
      "skipped",
      "total"
    ],
    "properties": {
      "filters": {
        "type": "object",
        "properties": {
          "epistemic": {
            "type": "string"
          },
          "channel": {
            "type": "string"
          },
          "kind": {
            "type": "string"
          },
          "subject": {
            "type": "string"
          },
          "scope": {
            "type": "string"
          }
        }
      },
      "items": {
        "type": "array",
        "items": {
          "type": "object",
          "required": [
            "objectId",
            "epistemic",
            "channel"
          ],
          "properties": {
            "objectId": {
              "type": "string"
            },
            "epistemic": {
              "type": "string",
              "enum": [
                "proved",
                "measured",
                "heuristic",
                "judged"
              ]
            },
            "channel": {
              "type": "string",
              "enum": [
                "checks",
                "facts",
                "signals",
                "judgments"
              ]
            },
            "kind": {
              "type": "string",
              "description": "facts/signals only"
            },
            "subject": {
              "type": "string",
              "description": "checks/facts/signals only"
            },
            "scope": {
              "type": "string"
            },
            "question": {
              "type": "string",
              "description": "judgments only"
            },
            "verdict": {
              "type": "string",
              "description": "judgments only"
            },
            "actor": {
              "type": "string",
              "description": "judgments only, read-only"
            },
            "rationale": {
              "type": "string",
              "description": "judgments only, read-only"
            },
            "unresolvedRefs": {
              "type": "array",
              "description": "T5 failed exact-reference tokens (requirement:/ko_/nop-code:/vfs: whole-field match), sorted by (field, token, reason); present only when non-empty. A failed token never produced a link or anchor.",
              "items": {
                "type": "object",
                "required": [
                  "field",
                  "token",
                  "reason"
                ],
                "properties": {
                  "field": {
                    "type": "string",
                    "enum": [
                      "subject",
                      "derivedFrom",
                      "inputs",
                      "suggests"
                    ],
                    "description": "the report field the failed token came from (the channel rides on the item)"
                  },
                  "token": {
                    "type": "string",
                    "description": "the exact token verbatim (no trim, no case folding)"
                  },
                  "reason": {
                    "type": "string",
                    "enum": [
                      "not-found",
                      "no-accepted-version",
                      "logical-key-conflict",
                      "wrong-target-type"
                    ]
                  },
                  "candidates": {
                    "type": "array",
                    "items": {
                      "type": "string"
                    },
                    "description": "logical-key-conflict only: the conflicting candidate ids, UTF-8 sorted"
                  }
                }
              }
            }
          }
        }
      },
      "counts": {
        "type": "object",
        "required": [
          "byEpistemic",
          "byChannel"
        ],
        "properties": {
          "byEpistemic": {
            "type": "object",
            "additionalProperties": {
              "type": "integer"
            }
          },
          "byChannel": {
            "type": "object",
            "additionalProperties": {
              "type": "integer"
            }
          }
        }
      },
      "malformed": {
        "type": "integer",
        "description": "body lines that failed the key: JSON parse"
      },
      "skipped": {
        "type": "integer",
        "description": "objects dropped for a missing/invalid epistemic or channel"
      },
      "total": {
        "type": "integer",
        "description": "always items.length (post-filter)"
      }
    }
  }
};

const TRACEABILITY_TOOL_PARAM_RENAMES = new Map<string, string>([['id', 'requirementId']]);

export function traceabilityToolSchemas(): Record<
  string,
  { inputSchema: Record<string, any>; outputSchema: unknown }
> {
  const derive = (path: string, outputSchemaName: string) => {
    const parameters = TRACEABILITY_OP_PARAMETERS[path] ?? [];
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const p of parameters) {
      const name = TRACEABILITY_TOOL_PARAM_RENAMES.get(p.name) ?? p.name;
      properties[name] = { ...(p.schema ?? { type: 'string' }), description: p.description };
      if (p.required) required.push(name);
    }
    properties['@selection'] = {
      type: 'string',
      description:
        'optional nop-style field projection over the envelope, e.g. "requirementId,coverage{implemented,verified}"; ' +
        'an unknown field is a hard -32602 error naming the field (same semantics as the canonical face)',
    };
    return {
      inputSchema: { type: 'object', properties, ...(required.length ? { required } : {}) },
      outputSchema: TRACEABILITY_RESPONSE_COMPONENTS[outputSchemaName],
    };
  };
  return {
    traceability_requirement: derive('/v1/traceability/requirement', 'TraceabilityResponse'),
    traceability_gaps: derive('/v1/traceability/gaps', 'TraceabilityGapsResponse'),
    symbol_trace: derive('/v1/traceability/symbol/{ref}', 'SymbolTraceResponse'),
    impact_analysis: derive('/v1/traceability/impact', 'ImpactAnalysisResponse'),
    derived_knowledge: derive('/v1/knowledge/derived', 'DerivedKnowledgeResponse'),
  };
}