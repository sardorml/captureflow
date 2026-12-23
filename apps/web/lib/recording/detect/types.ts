export const SENSITIVE_TYPES = [
  "email",
  "phone",
  "card",
  "bank",
  "key",
  "password",
  "address",
  "id",
] as const;
export type SensitiveType = (typeof SENSITIVE_TYPES)[number];
