// SakuraSync runs as a local app; a service worker only risks serving stale
// bundles after an update. Unregister any worker left by older builds and
// wipe its caches, then always load straight from the local server.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", async () => {
    try {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((registration) => registration.unregister()));
      const keys = await caches.keys();
      await Promise.all(keys
        .filter((key) => key.startsWith("sakurasync-") || key.startsWith("nimbus-"))
        .map((key) => caches.delete(key)));
    } catch (error) {
      console.warn("SakuraSync: cleanup failed", error);
    }
  });
}
