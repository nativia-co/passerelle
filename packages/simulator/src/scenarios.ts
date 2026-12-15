import type { FailureCode } from '@nativia/passerelle-core';

export interface Scenario {
  /** Last four digits of the phone number that trigger this scenario. */
  suffix: string;
  name: string;
  description: string;
}

/**
 * Like test card numbers: the last four digits of the phone number pick what the simulated
 * operator does. Any other number succeeds after the default delay.
 */
export const SCENARIOS: readonly Scenario[] = [
  { suffix: '0000', name: 'success', description: 'The customer confirms: succeeded after the default delay' },
  { suffix: '0001', name: 'insufficient_funds', description: 'Fails: balance too low' },
  { suffix: '0002', name: 'rejected_by_user', description: 'Fails: the customer refuses or enters a wrong PIN' },
  { suffix: '0003', name: 'timeout', description: 'The customer never answers: expired' },
  { suffix: '0004', name: 'operator_flaky', description: 'The operator API errors twice, then the payment succeeds (shows retries)' },
  { suffix: '0005', name: 'duplicate_webhook', description: 'Succeeds, and the webhook is delivered twice (test your idempotency)' },
  { suffix: '0006', name: 'invalid_account', description: 'Fails at once: no mobile money account for this number' },
  { suffix: '0007', name: 'limit_exceeded', description: 'Fails: daily or per transaction limit reached' },
  { suffix: '0008', name: 'slow_success', description: 'Succeeds after a long delay (network congestion)' },
  { suffix: '0009', name: 'manual', description: 'Stays pending until you approve or decline it in the dashboard; past its delay it becomes unconfirmed' },
  {
    suffix: '0010',
    name: 'network_cut',
    description: "The operator gets the request but its answer is lost: stays pending, found by id, then succeeds",
  },
  { suffix: '0011', name: 'operator_down', description: 'The operator cannot be reached at all: 502 operator_error after the retries' },
  { suffix: '0012', name: 'status_unavailable', description: "The operator's status API errors for 8 seconds, then the payment succeeds" },
  { suffix: '0013', name: 'late_webhook', description: 'Succeeds, but the webhook arrives 15 seconds after the status changed' },
];

export function scenarioFor(phone: string): Scenario {
  const suffix = phone.slice(-4);
  return SCENARIOS.find((s) => s.suffix === suffix) ?? SCENARIOS[0]!;
}

export const FAILURE_BY_SCENARIO: Partial<Record<string, { code: FailureCode; message: string }>> = {
  insufficient_funds: { code: 'insufficient_funds', message: 'Insufficient balance' },
  rejected_by_user: { code: 'rejected_by_user', message: 'The customer declined the request or entered a wrong PIN' },
  invalid_account: { code: 'invalid_account', message: 'This number has no mobile money account' },
  limit_exceeded: { code: 'limit_exceeded', message: 'Transaction limit exceeded' },
};
