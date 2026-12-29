// Protects: daysBetween gives the same answers on Android and iOS.
// Scope: every case in shared/vectors/days-between.json (the iOS side is DaysBetweenVectorsTests).
package {{ANDROID_PACKAGE}}.domain

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class DaysBetweenVectorsTest {
    /** Same case on iOS: DaysBetweenVectorsTests.testSharedVectors */
    @Test fun sharedVectors() {
        // domain/build.gradle.kts passes the directory; it is <repository root>/shared/vectors.
        val file = File(System.getProperty("gloop.vectorsDir"), "days-between.json")
        val cases = Json.parseToJsonElement(file.readText()).jsonObject.getValue("cases").jsonArray
        assertTrue(cases.isNotEmpty(), "no cases in $file")
        for (element in cases) {
            val c = element.jsonObject
            val expect = c.getValue("expect").let { if (it is JsonNull) null else it.jsonPrimitive.int }
            val actual = daysBetween(c.getValue("from").jsonPrimitive.content, c.getValue("to").jsonPrimitive.content)
            assertEquals(expect, actual, "case: ${c.getValue("name").jsonPrimitive.content}")
        }
    }
}
