import { latinDigits } from "./digits.ts";

/** Any common way of writing an Iranian mobile number → 09xxxxxxxxx, or null when it is not one. */
export function normalizeMobile(text: string): string | null {
  const digits = latinDigits(String(text)).replace(/[\s\-()]/g, "");
  const match = /^(?:\+98|0098|98|0)?(9\d{9})$/.exec(digits);
  return match ? `0${match[1]}` : null;
}

/** 0912***4567: enough to recognise a number in a log, not enough to read it out. */
export const maskMobile = (mobile: string) => `${mobile.slice(0, 4)}***${mobile.slice(-4)}`;

export const persianDigits = (text: string) => text.replace(/\d/g, (digit) => "۰۱۲۳۴۵۶۷۸۹"[Number(digit)]!);

/** Rials → toman, rounded, with Persian digits and the Persian thousands separator. */
export const formatToman = (rial: number) =>
  persianDigits(
    Math.round(rial / 10)
      .toString()
      .replace(/\B(?=(\d{3})+(?!\d))/g, "٬"),
  );
