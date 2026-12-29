/// Whole days from one calendar date to another, both written `YYYY-MM-DD`. Negative when `to` is earlier.
/// Returns nil when either string is not a real calendar date.
/// Pure arithmetic on purpose: no Calendar, no time zone, no clock, so iOS and Android cannot disagree.
/// Android has the same function in `DaysBetween.kt`; both are locked by `shared/vectors/days-between.json`
/// once the parity piece is installed.
public func daysBetween(from: String, to: String) -> Int? {
    guard let a = dayNumber(from), let b = dayNumber(to) else { return nil }
    return b - a
}

/// Days since 1970-01-01 in the proleptic Gregorian calendar, or nil for an invalid date.
func dayNumber(_ text: String) -> Int? {
    let chars = Array(text.utf8)
    guard chars.count == 10, chars[4] == 45, chars[7] == 45 else { return nil }
    func number(_ range: Range<Int>) -> Int? {
        var n = 0
        for i in range {
            guard chars[i] >= 48, chars[i] <= 57 else { return nil }
            n = n * 10 + Int(chars[i] - 48)
        }
        return n
    }
    guard let y = number(0..<4), let m = number(5..<7), let d = number(8..<10) else { return nil }
    guard (1...12).contains(m) else { return nil }
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
    let lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    guard d >= 1, d <= lengths[m - 1] else { return nil }
    let yy = m <= 2 ? y - 1 : y
    let era = (yy >= 0 ? yy : yy - 399) / 400
    let yoe = yy - era * 400
    let doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
    return era * 146097 + doe - 719468
}
