import Foundation

struct TodoDate {
    struct Match: Equatable {
        let range: NSRange
        let dueOn: String
        let title: String
    }

    var calendar: Calendar
    var locale: Locale

    init(timeZone: TimeZone = .autoupdatingCurrent, locale: Locale = .autoupdatingCurrent) {
        calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        self.locale = locale
    }

    private static let weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
    private static let months = ["january", "february", "march", "april", "may", "june",
                                 "july", "august", "september", "october", "november", "december"]
    private static func alternatives(_ names: [String]) -> String {
        names.map { "(?:\($0)|\($0.prefix(3)))" }.joined(separator: "|")
    }

    private static let suffix = try! NSRegularExpression(
        pattern: #"(?:^|\s)((?:(by|on|due)\s+)?(today|tod|tonight|tomorrow|tmrw|tmr|next week|(?:next\s+)?(?:"# +
            alternatives(weekdays) + #")|in\s+[0-9]+\s+(?:days?|weeks?)|(?:in\s+)?[0-9]+[dw]|[0-9]{1,2}\s+(?:"# +
            alternatives(months) + #")|(?:"# + alternatives(months) +
            #")\s+[0-9]{1,2}|[0-9]{1,2}/[0-9]{1,2}|[0-9]{4}-[0-9]{2}-[0-9]{2}))$"#,
        options: .caseInsensitive
    )

    func key(_ date: Date) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    func date(_ key: String) -> Date? {
        let parts = key.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return date(parts[0], parts[1], parts[2])
    }

    private func date(_ year: Int, _ month: Int, _ day: Int) -> Date? {
        guard (1...9999).contains(year),
              let result = calendar.date(from: DateComponents(year: year, month: month, day: day)),
              calendar.dateComponents([.year, .month, .day], from: result) ==
                DateComponents(year: year, month: month, day: day) else { return nil }
        return result
    }

    func adding(_ days: Int, to date: Date) -> Date? {
        guard (0...3_652_425).contains(days),
              let result = calendar.date(byAdding: .day, value: days, to: date),
              calendar.component(.year, from: result) <= 9999 else { return nil }
        return result
    }

    func parse(_ text: String, now: Date) -> Match? {
        let trimmed = String(text.reversed().drop(while: \.isWhitespace).reversed())
        let raw = trimmed as NSString
        guard let match = Self.suffix.firstMatch(in: trimmed, range: NSRange(location: 0, length: raw.length)) else { return nil }
        let phrase = raw.substring(with: match.range(at: 3))
        let prefixRange = match.range(at: 2)
        let prefix = prefixRange.location == NSNotFound ? nil : raw.substring(with: prefixRange).lowercased()
        let range = match.range(at: 1)
        let title = raw.substring(to: range.location).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return nil }
        let words = phrase.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
        if phrase.range(of: #"^(?:in\s+)?[0-9]+[dw]$"#, options: [.regularExpression, .caseInsensitive]) != nil {
            guard phrase.last == "d" || phrase.last == "w", words.first == "in" || prefix == "by" else { return nil }
        }
        if prefix == nil, phrase.range(of: #"^[A-Z]{3}$"#, options: .regularExpression) != nil,
           Self.weekdays.contains(where: { $0.prefix(3) == phrase.lowercased() }) { return nil }
        guard let due = resolve(words, now: now) else { return nil }
        return Match(range: range, dueOn: key(due), title: title)
    }

    private func resolve(_ words: [String], now: Date) -> Date? {
        let phrase = words.joined(separator: " ")
        switch phrase {
        case "today", "tod", "tonight": return now
        case "tomorrow", "tmrw", "tmr": return adding(1, to: now)
        case "next week": return adding(7, to: now)
        default: break
        }
        if let last = words.last, let day = Self.weekdays.firstIndex(where: { $0 == last || $0.prefix(3) == last }) {
            let today = calendar.component(.weekday, from: now) - 1
            let distance = (day - today + 7) % 7
            let offset = words.first == "next" ? 7 - (today + 6) % 7 + (day + 6) % 7 : (distance == 0 ? 7 : distance)
            return adding(offset, to: now)
        }
        if phrase.range(of: #"^(?:in )?[0-9]+ ?[dw](?:ays?|eeks?)?$"#, options: .regularExpression) != nil {
            let duration = phrase.hasPrefix("in ") ? phrase.dropFirst(3) : phrase[...]
            guard let amount = Int(duration.prefix(while: \.isNumber)) else { return nil }
            let (days, overflow) = amount.multipliedReportingOverflow(by: duration.contains("w") ? 7 : 1)
            return overflow ? nil : adding(days, to: now)
        }
        if phrase.contains("-") { return date(phrase) }

        let month: Int
        let day: Int
        if phrase.contains("/") {
            let numbers = phrase.split(separator: "/").compactMap { Int($0) }
            guard numbers.count == 2 else { return nil }
            let format = DateFormatter.dateFormat(fromTemplate: "Md", options: 0, locale: locale) ?? "M/d"
            let monthFirst = format.first(where: { $0 == "M" || $0 == "L" || $0 == "d" }) != "d"
            month = numbers[monthFirst ? 0 : 1]
            day = numbers[monthFirst ? 1 : 0]
        } else {
            guard let name = words.first(where: { $0.first?.isLetter == true }),
                  let index = Self.months.firstIndex(where: { $0 == name || $0.prefix(3) == name }),
                  let number = words.compactMap({ Int($0) }).first else { return nil }
            month = index + 1
            day = number
        }
        guard date(2000, month, day) != nil else { return nil }
        let year = calendar.component(.year, from: now)
        let today = calendar.startOfDay(for: now)
        return (year...year + 8).lazy.compactMap { date($0, month, day) }.first { $0 >= today }
    }

    func label(_ dueOn: String, now: Date) -> String {
        if dueOn == key(now) { return "Today" }
        if adding(1, to: now).map(key) == dueOn { return "Tomorrow" }
        guard let date = date(dueOn) else { return dueOn }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        if dueOn > key(now), let weekEnd = adding(6, to: now), dueOn <= key(weekEnd) {
            formatter.setLocalizedDateFormatFromTemplate("EEE")
        } else {
            formatter.setLocalizedDateFormatFromTemplate(calendar.isDate(date, equalTo: now, toGranularity: .year) ? "dMMM" : "dMMMy")
        }
        return formatter.string(from: date)
    }
}
