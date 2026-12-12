import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { Capacitor } from "@capacitor/core";
import { MOBILE_HOME, mobilePath } from "../../config/platform";

// Yield Logging: the mobile website's Data Entry → Enter Kg Manually.
//
// Mobile website only. The native iOS and Android apps share Mobile Home and
// the /mobile route tree with the website, so the tile is hidden there and
// the route is mounted only by the web router (router/routes.tsx), never by
// router/nativeRoutes.tsx; WebOnly also sends a native app home should it
// ever be reached.
//
// Who can use it: whoever can enter yield on desktop. The server saves a
// harvest only with yield:edit (POST/PUT /api/yield-entries), so that is the
// key; owners and admins hold every key.
export const YIELD_LOGGING_PERMISSION = "yield:edit";
export const YIELD_LOGGING_PATH = mobilePath("/yield-logging");

/** True on the mobile website / PWA; false inside the native iOS or Android app. */
export function isMobileWebsite(): boolean {
  return !Capacitor.isNativePlatform();
}

/** Renders its children on the website only; a native app is sent to Mobile Home. */
export function WebOnly({ children }: { children: ReactNode }) {
  return isMobileWebsite() ? <>{children}</> : <Navigate to={MOBILE_HOME} replace />;
}
