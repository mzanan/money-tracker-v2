import { clerkMiddleware } from "@clerk/nextjs/server";

import { cspDirectives } from "@/lib/contentSecurityPolicy";
import { convexUrl } from "@/lib/convex";

export default clerkMiddleware({
  contentSecurityPolicy: {
    strict: true,
    directives: cspDirectives(convexUrl()),
  },
});

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
    "/__clerk/(.*)",
  ],
};
