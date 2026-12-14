import SwiftUI
import StoreKit

enum AppStoreUpdate {
    static let page = URL(string: "itms-apps://apps.apple.com/app/id6830285669")!

    static func availableVersion(
        bundleID: String, currentVersion: String, country: String?, session: URLSession = .shared
    ) async -> String? {
        struct Lookup: Decodable {
            struct Listing: Decodable {
                let bundleId: String
                let version: String
            }
            let results: [Listing]
        }

        var lookup = URLComponents(string: "https://itunes.apple.com/lookup")!
        lookup.queryItems = [URLQueryItem(name: "bundleId", value: bundleID)]
        if let country {
            lookup.queryItems?.append(URLQueryItem(name: "country", value: country))
        }
        guard let url = lookup.url else { return nil }
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        guard let (data, response) = try? await session.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let result = try? JSONDecoder().decode(Lookup.self, from: data),
              let version = result.results.first(where: { $0.bundleId == bundleID })?.version,
              isNewer(current: currentVersion, latest: version) else { return nil }
        return version
    }

    static func isNewer(current: String, latest: String) -> Bool {
        func parts(_ value: String) -> [Int]? {
            let parts = value.split(separator: ".", omittingEmptySubsequences: false)
            guard (1...3).contains(parts.count) else { return nil }
            let numbers = parts.compactMap { Int($0) }
            guard numbers.count == parts.count, parts.allSatisfy({ $0.allSatisfy(\.isNumber) }) else { return nil }
            return numbers + Array(repeating: 0, count: 3 - numbers.count)
        }
        guard let installed = parts(current), let store = parts(latest) else { return false }
        return installed.lexicographicallyPrecedes(store)
    }
}

struct UpdateNoticePresentation {
    enum Offer: Equatable { case requiredUpdate, optionalUpdate }
    private var requiredShown = false
    private var optionalShown = false

    mutating func next(required: Bool, availableVersion: String?, dismissedVersion: String?,
                       lastOptionalShown: TimeInterval, now: TimeInterval) -> Offer? {
        guard let availableVersion else { return nil }
        if required {
            guard !requiredShown else { return nil }
            requiredShown = true
            return .requiredUpdate
        }
        guard !requiredShown && !optionalShown,
              availableVersion != dismissedVersion,
              now - lastOptionalShown >= 86_400 else { return nil }
        optionalShown = true
        return .optionalUpdate
    }
}

struct UpdateNoticeView: View {
    let required: Bool
    @State private var availableVersion: String?
    @State private var showing = false
    @State private var presentation = UpdateNoticePresentation()

    var body: some View {
        Color.clear.frame(width: 0, height: 0)
            .alert(required ? "Memnoter needs an update to keep syncing" : "Update available", isPresented: $showing) {
                Button("Open App Store") {
                    dismissOptional()
                    UIApplication.shared.open(AppStoreUpdate.page)
                }
                Button("Later", role: .cancel, action: dismissOptional)
            } message: {
                Text(required
                     ? "Your notes are still available on this device. Update Memnoter in the App Store to resume syncing."
                     : "A newer version of Memnoter is available in the App Store.")
            }
            .tint(Color("BrandAccent"))
            .task {
                guard let bundleID = Bundle.main.bundleIdentifier,
                      let installed = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
                else { return }
                // StoreKit returns a three-letter country code. iTunes lookup expects two.
                let storefrontCountry = await Storefront.current?.countryCode
                let country = storefrontCountry.flatMap { Locale(identifier: "und_\($0)").region?.identifier }
                    ?? Locale.current.region?.identifier
                let version = await AppStoreUpdate.availableVersion(
                    bundleID: bundleID, currentVersion: installed, country: country?.count == 2 ? country : nil
                )
                guard !Task.isCancelled else { return }
                availableVersion = version
                presentIfNeeded()
            }
            .onChange(of: required) { _, _ in presentIfNeeded() }
    }

    private func dismissOptional() {
        if !required, let availableVersion {
            UserDefaults.standard.set(availableVersion, forKey: "dismissedRelease")
        }
    }

    private func presentIfNeeded() {
        let now = Date().timeIntervalSince1970
        let defaults = UserDefaults.standard
        guard let offer = presentation.next(
            required: required, availableVersion: availableVersion,
            dismissedVersion: defaults.string(forKey: "dismissedRelease"),
            lastOptionalShown: defaults.double(forKey: "releasePopupShown"), now: now
        ) else { return }
        if offer == .requiredUpdate {
            if showing {
                // Replace the optional alert after its native dismissal finishes.
                showing = false
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(400))
                    showing = true
                }
            } else { showing = true }
        } else {
            defaults.set(now, forKey: "releasePopupShown")
            showing = true
        }
    }
}
