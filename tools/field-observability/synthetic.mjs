// synthetic.mjs — synthetic input isolation.
//
// Authority: docs/design/field-observability-epistemics.md §7.3.
// Synthetic input must carry explicit synthetic:true (else fail-loud exit 2);
// calibration of any synthetic input is always "not-rated" (no measured/proved numbers).

import { CALIBRATION_NOT_RATED } from './channels.mjs';
import { buildSweepReport } from './sweep.mjs';

export const SYNTHETIC_REPORT_SCHEMA = 'field-channel-report-v1';

/**
 * Validate synthetic isolation and build the deterministic report.
 * Unlike `sweep`, `synthetic-check` requires an explicit synthetic object.
 */
export function evaluateSynthetic(input) {
  return buildSweepReport(input, { requireSynthetic: true });
}

/** Verify that a synthetic report obeys mandatory synthetic:true and not-rated calibration. */
export function verifySyntheticIsolation(report, input) {
  const problems = [];
  if (input?.synthetic?.synthetic !== true) problems.push('synthetic:true is mandatory');
  if (report?.calibration !== CALIBRATION_NOT_RATED) {
    problems.push(`synthetic calibration must be ${CALIBRATION_NOT_RATED}`);
  }
  if (/^(measured|proved)$/.test(String(report?.calibration ?? ''))) {
    problems.push('synthetic calibration may not be measured or proved');
  }
  return problems.sort();
}
