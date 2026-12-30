export const REDACTION_RULES_VERSION: string;

export interface RedactionResult {
  text: string;
  count: number;
  categories: string[];
}

export function redactSensitiveText(input: string): RedactionResult;
