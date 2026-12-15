import { OPERATOR_REGISTRY } from './operators.generated.js';

export interface OperatorInfo {
  name: string;
  /** CSS variable holding the operator's own color. */
  color: string;
}

/** By API id. Generated from design/operators/operators.json, like the SDKs' lists. */
export const OPERATORS: Record<string, OperatorInfo> = Object.fromEntries(
  OPERATOR_REGISTRY.map((o) => [o.id, { name: o.name, color: o.color }]),
);

export const operatorInfo = (id: string): OperatorInfo => OPERATORS[id] ?? { name: id, color: 'var(--pas-color-ink-400)' };
