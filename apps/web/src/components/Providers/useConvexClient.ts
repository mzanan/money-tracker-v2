"use client";

import { ConvexReactClient } from "convex/react";
import { useState } from "react";

export function useConvexClient(url: string) {
  const [client] = useState(() => new ConvexReactClient(url));
  return client;
}
