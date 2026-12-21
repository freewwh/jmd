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
