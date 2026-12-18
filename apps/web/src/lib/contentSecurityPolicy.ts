import { convexOrigins } from "./convex";

export function cspDirectives(convexUrl: string) {
  return {
    "connect-src": convexOrigins(convexUrl),
    "img-src": ["data:"],
    "base-uri": ["self"],
    "object-src": ["none"],
    "frame-ancestors": ["none"],
  };
}
