/** Only catches obvious slips before a request is sent; the server decides whether the address is known. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function looksLikeEmail(value: string): boolean {
  return EMAIL_SHAPE.test(value.trim());
}

export interface PasswordChecks {
  minLength: boolean;
  hasLower: boolean;
  hasUpper: boolean;
  hasDigit: boolean;
  hasSymbol: boolean;
}

export interface PasswordStrength {
  checks: PasswordChecks;
  score: 0 | 1 | 2 | 3 | 4;
  label: "Weak" | "Fair" | "Good" | "Strong";
  valid: boolean;
}

/** Evaluates password rules matching POST /api/v1/auth/register server validation. */
export function evaluatePassword(password: string): PasswordStrength {
  const checks: PasswordChecks = {
    minLength: password.length >= 10,
    hasLower: /[a-z]/.test(password),
    hasUpper: /[A-Z]/.test(password),
    hasDigit: /\d/.test(password),
    hasSymbol: /[^A-Za-z0-9]/.test(password),
  };
  const requiredPassed =
    Number(checks.minLength) +
    Number(checks.hasLower) +
    Number(checks.hasUpper) +
    Number(checks.hasDigit);
  const valid = checks.minLength && checks.hasLower && checks.hasUpper && checks.hasDigit;
  if (valid && checks.hasSymbol && password.length >= 12) {
    return { checks, score: 4, label: "Strong", valid };
  }
  if (valid) {
    return { checks, score: 3, label: "Good", valid };
  }
  if (requiredPassed >= 3) {
    return { checks, score: 2, label: "Fair", valid: false };
  }
  return { checks, score: password.length > 0 ? 1 : 0, label: "Weak", valid: false };
}
