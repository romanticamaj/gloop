// Protects: day counting between two calendar dates, including leap years and invalid input.
// Scope: daysBetween (pure function).
package {{ANDROID_PACKAGE}}.domain

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class DaysBetweenTest {
    @Test fun countsWholeDaysForward() = assertEquals(350, daysBetween("2026-01-15", "2026-12-31"))

    @Test fun isNegativeWhenTargetIsEarlier() = assertEquals(-1, daysBetween("2026-03-01", "2026-02-28"))

    @Test fun crossesLeapDay() = assertEquals(2, daysBetween("2028-02-28", "2028-03-01"))

    @Test fun rejectsDatesThatDoNotExist() {
        assertNull(daysBetween("2026-02-30", "2026-03-01"))
        assertNull(daysBetween("2026-1-5", "2026-03-01"))
    }
}
