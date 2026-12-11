import type { CapacitorConfig } from "@capacitor/cli";

// The iOS app is a native shell around the live site, so cafes, votes and videos stay current without an
// App Store update. Native plugins (location, haptics, share, status bar) are bridged into the page.
const config: CapacitorConfig = {
  appId: "com.yousephelkhouly.caffeinate",
  appName: "Caffeinate",
  // Only the offline screen ships inside the app; everything else loads from the server below.
  webDir: "mobile/www",
  server: {
    url: "https://caffeinate.live",
    errorPath: "offline.html",
  },
  ios: {
    contentInset: "never",
    backgroundColor: "#ffffff",
    limitsNavigationsToAppBoundDomains: false,
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1200,
      backgroundColor: "#ffffff",
      showSpinner: false,
    },
  },
};

export default config;
