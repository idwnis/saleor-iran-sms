/** Turns Persian (۱۲۳) and Arabic (١٢٣) digits into Latin ones. */
export const latinDigits = (text: string) =>
  text.replace(/[۰-۹٠-٩]/g, (digit) => String(digit.charCodeAt(0) & 0xf));
