import CoreLocation
import SwiftUI
import WidgetKit

// The Caffeinate home-screen and lock-screen widget: the open cafes closest to you, refreshed about every half
// hour. It asks caffeinate.live for the cafes around a coarse point (about a kilometre), then sorts them by the
// phone's exact position itself, so the precise location never leaves the phone.

// MARK: - Data

struct Cafe: Decodable, Identifiable {
    let id: Int
    let name: String
    let lat: Double
    let lng: Double
    let status: String
    let label: String
    let votes: Int
}

struct Area: Decodable {
    let located: Bool
    let city: String?
    let cafes: [Cafe]
}

struct NearbyCafe: Identifiable {
    let cafe: Cafe
    let metres: Double?
    var id: Int { cafe.id }
    var isOpen: Bool { cafe.status == "open" || cafe.status == "closing" }

    // "350 m" or "1.2 km", with a walking time at 80 m a minute, like the app.
    var distance: String? {
        guard let m = metres else { return nil }
        let mins = max(1, Int((m / 80).rounded()))
        let d = m < 1000 ? "\(Int(m.rounded())) m" : String(format: "%.1f km", m / 1000)
        return "\(d) · \(mins) min"
    }

    var colour: Color {
        switch cafe.status {
        case "open": return .open
        case "closing": return .closing
        case "closed": return .closed
        default: return .unknown
        }
    }
}

struct CafeEntry: TimelineEntry {
    let date: Date
    let cafes: [NearbyCafe]
    let located: Bool
    let city: String?
    let note: String?

    static let placeholder = CafeEntry(
        date: .now,
        cafes: [
            NearbyCafe(cafe: Cafe(id: 1, name: "Dineen Coffee Co.", lat: 0, lng: 0, status: "open", label: "Open · closes 6:00 p.m.", votes: 12), metres: 210),
            NearbyCafe(cafe: Cafe(id: 2, name: "Pilot Coffee", lat: 0, lng: 0, status: "open", label: "Open · closes 7:00 p.m.", votes: 8), metres: 420),
            NearbyCafe(cafe: Cafe(id: 3, name: "Sam James Coffee Bar", lat: 0, lng: 0, status: "closing", label: "Closes in 40 min", votes: 5), metres: 650),
        ],
        located: true,
        city: "Toronto",
        note: nil
    )
}

// MARK: - Location

// One fix from iOS, for widgets that the app has been allowed to locate (NSWidgetWantsLocation, and the app's
// own "while using" permission). Gives up after a few seconds so the timeline still refreshes.
final class OneShotLocation: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var finish: ((CLLocation?) -> Void)?

    func request(_ done: @escaping (CLLocation?) -> Void) {
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
        guard manager.isAuthorizedForWidgetUpdates else { return done(nil) }
        finish = done
        manager.requestLocation()
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [weak self] in self?.complete(nil) }
    }

    private func complete(_ location: CLLocation?) {
        finish?(location)
        finish = nil
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        complete(locations.last)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        complete(nil)
    }
}

// MARK: - Timeline

struct Provider: TimelineProvider {
    private static var locator = OneShotLocation()

    func placeholder(in context: Context) -> CafeEntry { .placeholder }

    func getSnapshot(in context: Context, completion: @escaping (CafeEntry) -> Void) {
        if context.isPreview { return completion(.placeholder) }
        load { completion($0) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<CafeEntry>) -> Void) {
        load { entry in
            let next = Calendar.current.date(byAdding: .minute, value: 30, to: entry.date) ?? entry.date.addingTimeInterval(1800)
            completion(Timeline(entries: [entry], policy: .after(next)))
        }
    }

    private func load(_ done: @escaping (CafeEntry) -> Void) {
        Self.locator = OneShotLocation()
        Self.locator.request { location in
            Task {
                done(await fetch(at: location))
            }
        }
    }

    private func fetch(at location: CLLocation?) async -> CafeEntry {
        var components = URLComponents(string: "https://caffeinate.live/api/widget")!
        if let c = location?.coordinate {
            // Two decimals: about a kilometre, so the request is coarse and shared by everyone nearby.
            components.queryItems = [
                URLQueryItem(name: "lat", value: String(format: "%.2f", c.latitude)),
                URLQueryItem(name: "lng", value: String(format: "%.2f", c.longitude)),
            ]
        }
        do {
            let (data, _) = try await URLSession.shared.data(from: components.url!)
            let area = try JSONDecoder().decode(Area.self, from: data)
            let nearby = area.cafes.map { cafe -> NearbyCafe in
                guard let here = location else { return NearbyCafe(cafe: cafe, metres: nil) }
                let there = CLLocation(latitude: cafe.lat, longitude: cafe.lng)
                return NearbyCafe(cafe: cafe, metres: here.distance(from: there))
            }
            // Open cafes first, closest first; without a location, the server's order (most votes first).
            let sorted = location == nil
                ? nearby
                : nearby.sorted { a, b in
                    if a.isOpen != b.isOpen { return a.isOpen }
                    return (a.metres ?? 0) < (b.metres ?? 0)
                }
            let note = location == nil ? "Allow location in Caffeinate for cafes near you" : nil
            return CafeEntry(date: .now, cafes: sorted, located: location != nil, city: area.city, note: note)
        } catch {
            return CafeEntry(date: .now, cafes: [], located: location != nil, city: nil, note: "Couldn't reach caffeinate.live")
        }
    }
}

// MARK: - Views

extension Color {
    static let brand = Color(red: 0xD7 / 255, green: 0x26 / 255, blue: 0x1E / 255)
    static let ink = Color(red: 0x17 / 255, green: 0x14 / 255, blue: 0x0F / 255)
    static let ink2 = Color(red: 0x6B / 255, green: 0x67 / 255, blue: 0x5F / 255)
    static let paper = Color(red: 0xFF / 255, green: 0xFE / 255, blue: 0xFB / 255)
    static let open = Color(red: 0x1F / 255, green: 0x8A / 255, blue: 0x4C / 255)
    static let closing = Color(red: 0xC9 / 255, green: 0x8A / 255, blue: 0x00 / 255)
    static let closed = Color(red: 0xA3 / 255, green: 0xA2 / 255, blue: 0x9B / 255)
    static let unknown = Color(red: 0xCF / 255, green: 0xCE / 255, blue: 0xC7 / 255)
}

func cafeLink(_ cafe: Cafe) -> URL { URL(string: "caffeinate://cafe/\(cafe.id)")! }

struct Wordmark: View {
    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "cup.and.saucer.fill").font(.system(size: 11, weight: .bold)).foregroundColor(.brand)
            Text("caffeinate").font(.system(size: 12, weight: .heavy, design: .rounded)).foregroundColor(.ink).tracking(-0.4)
        }
    }
}

struct StatusDot: View {
    let colour: Color
    var body: some View { Circle().fill(colour).frame(width: 7, height: 7) }
}

struct SmallView: View {
    let entry: CafeEntry
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Wordmark()
            Spacer(minLength: 2)
            if let top = entry.cafes.first {
                Text(entry.located ? (top.isOpen ? "Closest open" : "Closest to you") : "Top in \(entry.city ?? "Toronto")")
                    .font(.system(size: 10, weight: .semibold)).foregroundColor(.brand).textCase(.uppercase).tracking(0.6)
                Text(top.cafe.name)
                    .font(.system(size: 17, weight: .bold, design: .rounded)).foregroundColor(.ink)
                    .lineLimit(2).minimumScaleFactor(0.8).tracking(-0.3)
                HStack(spacing: 5) {
                    StatusDot(colour: top.colour)
                    Text(top.distance ?? "\(top.cafe.votes) votes").font(.system(size: 11, weight: .medium)).foregroundColor(.ink2)
                }
                Text(top.cafe.label).font(.system(size: 10)).foregroundColor(.ink2).lineLimit(1)
            } else {
                Text(entry.note ?? "No cafes nearby yet").font(.system(size: 12, weight: .medium)).foregroundColor(.ink2)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .widgetURL(entry.cafes.first.map { cafeLink($0.cafe) })
    }
}

struct MediumView: View {
    let entry: CafeEntry
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Wordmark()
                Spacer()
                Text(entry.located ? "Open near you" : "Top in \(entry.city ?? "Toronto")")
                    .font(.system(size: 10, weight: .semibold)).foregroundColor(.brand).textCase(.uppercase).tracking(0.6)
            }
            if entry.cafes.isEmpty {
                Spacer()
                Text(entry.note ?? "No cafes nearby yet").font(.system(size: 13, weight: .medium)).foregroundColor(.ink2)
                Spacer()
            } else {
                ForEach(Array(entry.cafes.prefix(3))) { near in
                    Link(destination: cafeLink(near.cafe)) {
                        HStack(spacing: 8) {
                            StatusDot(colour: near.colour)
                            Text(near.cafe.name)
                                .font(.system(size: 14, weight: .semibold, design: .rounded)).foregroundColor(.ink).lineLimit(1).tracking(-0.2)
                            Spacer(minLength: 6)
                            Text(near.distance ?? near.cafe.label)
                                .font(.system(size: 11, weight: .medium, design: .monospaced)).foregroundColor(.ink2).lineLimit(1)
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

struct LockScreenView: View {
    let entry: CafeEntry
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if let top = entry.cafes.first {
                HStack(spacing: 4) {
                    Image(systemName: "cup.and.saucer.fill").font(.system(size: 11, weight: .bold))
                    Text(top.cafe.name).font(.system(size: 14, weight: .bold)).lineLimit(1)
                }
                Text([top.distance, top.cafe.label].compactMap { $0 }.joined(separator: " · "))
                    .font(.system(size: 12)).lineLimit(1)
            } else {
                HStack(spacing: 4) {
                    Image(systemName: "cup.and.saucer.fill").font(.system(size: 11, weight: .bold))
                    Text("Caffeinate").font(.system(size: 14, weight: .bold))
                }
                Text(entry.note ?? "No cafes nearby yet").font(.system(size: 12)).lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .widgetURL(entry.cafes.first.map { cafeLink($0.cafe) })
    }
}

struct CaffeinateWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: CafeEntry

    var body: some View {
        switch family {
        case .accessoryRectangular:
            LockScreenView(entry: entry).widgetBackground(.clear)
        case .systemMedium:
            MediumView(entry: entry).padding(14).widgetBackground(.paper)
        default:
            SmallView(entry: entry).padding(14).widgetBackground(.paper)
        }
    }
}

extension View {
    // iOS 17 wants widgets to declare their background; earlier versions draw it themselves.
    @ViewBuilder func widgetBackground(_ colour: Color) -> some View {
        if #available(iOS 17.0, *) {
            containerBackground(colour, for: .widget)
        } else {
            background(colour)
        }
    }
}

// MARK: - Widget

struct CaffeinateWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "CaffeinateWidget", provider: Provider()) { entry in
            CaffeinateWidgetView(entry: entry)
        }
        .configurationDisplayName("Coffee near you")
        .description("The open cafes closest to you, ranked by live votes.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}

@main
struct CaffeinateWidgetBundle: WidgetBundle {
    var body: some Widget {
        CaffeinateWidget()
    }
}
