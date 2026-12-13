import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatCount(count: number, unit: string) {
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}
