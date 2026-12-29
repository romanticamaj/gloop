package {{ANDROID_PACKAGE}}.domain

/**
 * Whole days from one calendar date to another, both written `YYYY-MM-DD`. Negative when `to` is earlier.
 * Returns null when either string is not a real calendar date.
 * Pure arithmetic on purpose: no java.time, no time zone, no clock, so iOS and Android cannot disagree.
 * iOS has the same function in `DaysBetween.swift`; both are locked by `shared/vectors/days-between.json`
 * once the parity piece is installed.
 */
fun daysBetween(from: String, to: String): Int? {
    val a = dayNumber(from) ?: return null
    val b = dayNumber(to) ?: return null
    return b - a
}

/** Days since 1970-01-01 in the proleptic Gregorian calendar, or null for an invalid date. */
internal fun dayNumber(text: String): Int? {
    if (text.length != 10 || text[4] != '-' || text[7] != '-') return null
    fun number(start: Int, end: Int): Int? {
        var n = 0
        for (i in start until end) {
            val c = text[i]
            if (c < '0' || c > '9') return null
            n = n * 10 + (c - '0')
        }
        return n
    }
    val y = number(0, 4) ?: return null
    val m = number(5, 7) ?: return null
    val d = number(8, 10) ?: return null
    if (m !in 1..12) return null
    val leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
    val lengths = intArrayOf(31, if (leap) 29 else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)
    if (d < 1 || d > lengths[m - 1]) return null
    val yy = if (m <= 2) y - 1 else y
    val era = (if (yy >= 0) yy else yy - 399) / 400
    val yoe = yy - era * 400
    val doy = (153 * (m + (if (m > 2) -3 else 9)) + 2) / 5 + d - 1
    val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
    return era * 146097 + doe - 719468
}
