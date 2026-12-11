// Native features when the site runs inside the iOS app (Capacitor), with browser fallbacks on the web.
import { Capacitor } from "@capacitor/core";

export const isNativeApp = () => Capacitor.isNativePlatform();

type Coords = { lat: number; lng: number };

// Watches the visitor's position. In the app this uses iOS location services directly, so iOS asks once
// instead of the web view asking a second time. Returns a function that stops watching.
export function watchLocation(onFix: (c: Coords) => void): () => void {
  if (!isNativeApp()) {
    const id = navigator.geolocation?.watchPosition(
      (p) => onFix({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => {},
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
    return () => id != null && navigator.geolocation.clearWatch(id);
  }
  let watchId: string | null = null;
  let stopped = false;
  import("@capacitor/geolocation").then(async ({ Geolocation }) => {
    try {
      const id = await Geolocation.watchPosition({ enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 }, (p) => {
        if (p) onFix({ lat: p.coords.latitude, lng: p.coords.longitude });
      });
      if (stopped) Geolocation.clearWatch({ id });
      else watchId = id;
    } catch {
      // Permission denied: the app falls back to IP location.
    }
  });
  return () => {
    stopped = true;
    if (watchId) import("@capacitor/geolocation").then(({ Geolocation }) => Geolocation.clearWatch({ id: watchId! }));
  };
}

export function tapFeedback() {
  if (isNativeApp()) import("@capacitor/haptics").then(({ Haptics, ImpactStyle }) => Haptics.impact({ style: ImpactStyle.Medium }));
}

// Opens the native share sheet; false when sharing isn't available (desktop browsers).
export async function share(title: string, text: string, url: string) {
  if (isNativeApp()) {
    const { Share } = await import("@capacitor/share");
    await Share.share({ title, text, url }).catch(() => {});
    return true;
  }
  if (!navigator.share) return false;
  await navigator.share({ title, text, url }).catch(() => {});
  return true;
}
