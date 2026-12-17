import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

const twMerge = extendTailwindMerge<"account-card-tone" | "surface">({
  extend: {
    theme: {
      radius: ["card", "inset", "control", "fab", "account-card"],
      spacing: [
        "header",
        "bottom-nav",
        "consent-gap",
        "install-hint",
        "sidebar",
        "account-card",
      ],
      animate: [
        "ticker",
        "row-in",
        "bar-grow",
        "sync-pending",
        "sync-done",
        "enter",
      ],
      shadow: ["soft", "float", "card"],
      ease: ["soft"],
    },
    classGroups: {
      "font-size": [{ text: ["micro", "caption", "meta", "eyebrow"] }],
      bottom: [{ bottom: ["fab", "consent"] }],
      "ring-color": [{ ring: ["income", "expense"] }],
      surface: [{ surface: ["card"] }],
      "bg-image": [{ bg: ["glow", "app-glow"] }],
      "account-card-tone": [
        {
          "account-card": [
            "brand",
            "graphite",
            "forest",
            "sand",
            "ocean",
            "bronze",
            "plum",
          ],
        },
      ],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
