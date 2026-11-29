import { useEffect, useState } from "react";

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

const APP_WORKER_PATH = "/sw.js";

export function usePwa() {
  const [isOnline, setIsOnline] = useState(true);
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);
  const [showIosInstructions, setShowIosInstructions] = useState(false);

  useEffect(() => {
    const updateConnection = () => setIsOnline(navigator.onLine);
    const captureInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as InstallPromptEvent);
    };
    const clearInstallPrompt = () => setInstallPrompt(null);
    const userAgent = navigator.userAgent;
    const isAppleMobile = /iPhone|iPad|iPod/i.test(userAgent);
    const isSafari = /Safari/i.test(userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(userAgent);

    setIsOnline(navigator.onLine);
    setShowIosInstructions(isAppleMobile && isSafari);
    window.addEventListener("online", updateConnection);
    window.addEventListener("offline", updateConnection);
    window.addEventListener("beforeinstallprompt", captureInstallPrompt);
    window.addEventListener("appinstalled", clearInstallPrompt);

    void registerOfflineWorker();

    return () => {
      window.removeEventListener("online", updateConnection);
      window.removeEventListener("offline", updateConnection);
      window.removeEventListener("beforeinstallprompt", captureInstallPrompt);
      window.removeEventListener("appinstalled", clearInstallPrompt);
    };
  }, []);

  async function installApp() {
    if (!installPrompt) return;
    const prompt = installPrompt;
    setInstallPrompt(null);
    await prompt.prompt();
    await prompt.userChoice;
  }

  return {
    isOnline,
    canInstall: installPrompt !== null,
    showIosInstructions,
    installApp,
  };
}

async function registerOfflineWorker() {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;

  const hostname = window.location.hostname.toLowerCase();
  const firstLabel = hostname.split(".")[0] ?? "";
  const previewSuffix = [".lovable.app", ".gpt-eng.com", ".gptengineer.run"].some((suffix) =>
    hostname.endsWith(suffix),
  );
  const isWorkspacePreview =
    previewSuffix && /^(?:id-preview|preview)(?:-[a-z0-9]+)?--.+$/.test(firstLabel);
  const isDevPreview =
    /^project--.+-dev\.(?:lovable\.app|gpt-eng\.com|gptengineer\.run)$/.test(hostname);
  const isLovableProjectDomain =
    hostname === "lovableproject.com" || hostname.endsWith(".lovableproject.com");
  const isLovableProjectDevDomain =
    hostname === "lovableproject-dev.com" || hostname.endsWith(".lovableproject-dev.com");
  const isBetaDomain = hostname === "beta.lovable.dev" || hostname.endsWith(".beta.lovable.dev");
  const isInFrame = window.self !== window.top;
  const swDisabled = new URLSearchParams(window.location.search).get("sw") === "off";
  const shouldRegister =
    import.meta.env.PROD &&
    !isInFrame &&
    !isWorkspacePreview &&
    !isDevPreview &&
    !isLovableProjectDomain &&
    !isLovableProjectDevDomain &&
    !isBetaDomain &&
    !swDisabled;

  if (!shouldRegister) {
    await unregisterAppWorkers();
    return;
  }

  try {
    const registration = await navigator.serviceWorker.register(APP_WORKER_PATH, { scope: "/" });
    await cacheCurrentPage(registration);
  } catch {
    // The app remains usable online even when browser storage blocks installation.
  }
}

async function unregisterAppWorkers() {
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(
      registrations.map(async (registration) => {
        const workers = [registration.active, registration.waiting, registration.installing];
        const belongsToApp = workers.some((worker) => {
          if (!worker) return false;
          try {
            return new URL(worker.scriptURL).pathname === APP_WORKER_PATH;
          } catch {
            return false;
          }
        });
        if (belongsToApp) await registration.unregister();
      }),
    );
  } catch {
    // Preview cleanup is best-effort; do not interrupt the dashboard.
  }
}

async function cacheCurrentPage(registration: ServiceWorkerRegistration) {
  try {
    const cache = await caches.open(`workbox-runtime-${registration.scope}`);
    const page = await cache.match(window.location.pathname);
    if (!page) await cache.add(window.location.pathname);
  } catch {
    // Ignore pages that the browser or host does not allow into Cache Storage.
  }
}