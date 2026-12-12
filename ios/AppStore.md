# App Store listing: Caffeinate

Everything App Store Connect asks for, ready to paste. Bundle ID `com.yousephelkhouly.caffeinate`, team `WD3DUY4QH4`,
App Store Connect app ID 6846568074. CI signs and uploads with the "GitHub CI" API key (ID VTQJPXF7XD, Admin).

## App information

| Field | Value |
|---|---|
| Name | Caffeinate: Coffee Near You ("Caffeinate" alone is taken on the App Store; the icon on the phone still says Caffeinate) |
| Subtitle (30) | Canada's cafes, ranked live |
| Primary category | Food & Drink |
| Secondary category | Travel |
| Content rights | Does not contain third-party content it lacks rights to. Videos play in TikTok's own embedded player; cafe data comes from OpenStreetMap and Overture Maps under their open licences. |
| Age rating | 4+ (answer "None" to every question; there is no unrestricted web access, chat or user profiles) |
| Privacy policy URL | https://caffeinate.live/privacy |
| Support URL | https://caffeinate.live/support |
| Marketing URL | https://caffeinate.live |
| Price | Free |
| Availability | Canada (add the US if you want it findable there; outside Canada the app opens in downtown Toronto) |

## Version 1.0

**Promotional text (170)**
Find the best coffee near you, for you. Live votes from your city, not Google stars.

**Description**
Caffeinate shows the best cafe near you right now, ranked by live votes from people in your city, not by star ratings. Every cafe in Canada is on the map.

• Every cafe in Canada on one map, with what's open now
• "Closest to you" with walking times
• Your city's top 10, ranked by live votes and updated the moment someone votes
• Filter by what you need: laptop-friendly, quiet, good for meetings, date spot
• Watch TikToks people have posted about each cafe
• TikToks, hours and directions in one tap
• Vote and tag cafes without making an account
• A home-screen and lock-screen widget with the open cafes closest to you

No ads. No sign-up. Your precise location never leaves your phone, even for the widget.

**Keywords (100)**
coffee,cafe,canada,toronto,montreal,vancouver,espresso,latte,widget,study,laptop,coffee shop,near me

**What's New**
First release.

## App Privacy (nutrition label)

Answer "Yes, we collect data". Tracking: **No** for every type.

| Data type | Collected | Linked to user | Purpose |
|---|---|---|---|
| Location → Coarse location | Yes (estimated from IP by the host; the widget sends a point rounded to about a kilometre; neither is stored) | No | App Functionality |
| Identifiers → User ID | Yes (anonymous Supabase ID) | Yes | App Functionality |
| User Content → Other User Content | Yes (votes and tags) | Yes | App Functionality |

Precise location is **not** collected: the app and the widget use it on device only.

## App Review notes

> Caffeinate needs no login: it signs each device in anonymously so votes count once.
> To test: allow location (or deny it; the app uses approximate location, or downtown Toronto outside Canada). Tap any cafe in the list or map,
> tap "Vote for this cafe", and watch the count update. Tap "Watch videos" for the TikTok feed.
> Native features: a WidgetKit home-screen widget (small and medium) and lock-screen widget showing the open cafes
> closest to you, which deep-link into the app (caffeinate://cafe/<id>); iOS location services; haptic feedback on
> voting; the system share sheet (Share on a cafe); and an offline screen when there is no connection.
> To see the widget: long-press the home screen, tap +, search "Caffeinate".
> Reviewers outside Canada will see downtown Toronto; the map covers every Canadian city.

Sign-in required: **No**. Demo account: not needed.

## Screenshots

Ready to upload in `ios/screenshots/6.9` (1320 × 2868, required) and `ios/screenshots/6.7` (1290 × 2796):
1. Map + "Open now near you" sheet
2. Toronto top 10
3. A cafe page with TikToks, vote button and tags
4. TikTok feed full screen
5. The widget on a home screen (a rendered mock; retake it from a phone once the TestFlight build is installed)

Regenerate with `node ios/screenshots/shoot.mjs` (needs `npm i puppeteer-core` and Google Chrome).

## Export compliance

`ITSAppUsesNonExemptEncryption` is set to `false` in Info.plist (the app only uses HTTPS), so no questions on upload.
