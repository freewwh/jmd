/**
 * Small platform helpers shared by the React app.
 *
 * `isAndroid` is only true inside the Tauri Android shell; the web mock and
 * desktop builds keep their existing behaviour.
 */
export const isAndroid =
  typeof window !== "undefined" &&
  "__TAURI_INTERNALS__" in window &&
  /Android/i.test(navigator.userAgent);

type BackHandler = () => boolean;

const backHandlers: BackHandler[] = [];

/** Registers a hardware-back handler. Later registrations run first (LIFO). */
export function registerBackHandler(handler: BackHandler): () => void {
  backHandlers.push(handler);
  return () => {
    const index = backHandlers.indexOf(handler);
    if (index >= 0) backHandlers.splice(index, 1);
  };
}

function installBackHandler(): void {
  if (typeof window === "undefined") return;
  (window as unknown as { __jmHandleBack?: () => boolean }).__jmHandleBack = () => {
    for (let index = backHandlers.length - 1; index >= 0; index -= 1) {
      try {
        if (backHandlers[index]()) return true;
      } catch {
        // Ignore a failing handler and let older ones try.
      }
    }
    return false;
  };
}

installBackHandler();

/**
 * Safe-area insets pushed from the Android shell (see MainActivity.kt).
 * WebView does not expose `env(safe-area-inset-*)` reliably on Android, so the
 * native side measures system bars / display cutout and calls this hook. CSS
 * falls back to `env()` when the hook is never called (e.g. desktop builds).
 */
function applySafeInsets(top: number, right: number, bottom: number, left: number): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement.style;
  const clamp = (value: number) => `${Math.max(0, Number.isFinite(value) ? value : 0).toFixed(2)}px`;
  root.setProperty("--jm-safe-top", clamp(top));
  root.setProperty("--jm-safe-right", clamp(right));
  root.setProperty("--jm-safe-bottom", clamp(bottom));
  root.setProperty("--jm-safe-left", clamp(left));
}

if (typeof window !== "undefined") {
  (window as unknown as { __jmApplyInsets?: typeof applySafeInsets }).__jmApplyInsets = applySafeInsets;
}
