package expo.modules.sociodevice

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// The app's release build runs R8, which renames classes and fields: every name socio-device's
// Kotlin compares or reflects on must be kept by consumer-rules.pro (socio-181). Reads the module's
// sources: each `const val` holding a class name needs a `-keepnames class` for it, a package
// prefix (ending in a dot) one for its `**`, and each `*_FIELD` constant of a file that names a
// class a `-keepclassmembers` line for it in that class's block. A reflective field lookup by a
// literal string, which this can't see, fails too.
class ConsumerRulesTest {
  private val moduleDir: File =
    generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
      .firstOrNull { File(it, "consumer-rules.pro").isFile && File(it, "src/main/java").isDirectory }
      ?: throw AssertionError("no consumer-rules.pro above ${System.getProperty("user.dir")}")

  private val rules = File(moduleDir, "consumer-rules.pro").readLines().map { it.trim() }.filter { !it.startsWith("#") }

  private val sources = File(moduleDir, "src/main/java").walk().filter { it.extension == "kt" }.toList()

  private val nameConstant = Regex("""const val (\w+) = "((?:[a-z][a-z0-9_]*\.)+(?:[A-Z][\w$]*)?)"""")

  private val fieldConstant = Regex("""const val (\w+_FIELD) = "(\w+)"""")

  private fun keepsName(name: String) = rules.any { it.startsWith("-keepnames class $name") && (it == "-keepnames class $name" || it.startsWith("-keepnames class $name ")) }

  private fun memberBlock(className: String): List<String> {
    val start = rules.indexOfFirst { it == "-keepclassmembers class $className {" }
    if (start < 0) {
      return emptyList()
    }
    return rules.drop(start + 1).takeWhile { it != "}" }
  }

  @Test
  fun keepsEveryNameTheCodeLooksUp() {
    val names = sources.flatMap { file -> nameConstant.findAll(file.readText()).map { it.groupValues[2] }.toList() }
    assertEquals(setOf(Dialogs.BIOMETRIC, Menus.MENU_VIEW), names.toSet())
    for (name in names) {
      if (name.endsWith(".")) {
        assertTrue("a -keepnames rule for $name**", rules.any { it.startsWith("-keepnames class $name** ") || it == "-keepnames class $name**" })
      } else {
        assertTrue("a -keepnames rule for $name", keepsName(name))
      }
    }
  }

  @Test
  fun keepsEveryFieldTheCodeReflectsOn() {
    for (file in sources) {
      val text = file.readText()
      val fields = fieldConstant.findAll(text).map { it.groupValues[2] }.toList()
      if (fields.isEmpty()) {
        continue
      }
      val classes = nameConstant.findAll(text).map { it.groupValues[2] }.filter { !it.endsWith(".") }.toList()
      assertEquals("one class named in ${file.name}", 1, classes.size)
      val block = memberBlock(classes.single())
      for (field in fields) {
        assertTrue("$field kept in ${classes.single()}", block.any { it.endsWith(" $field;") })
      }
    }
    assertEquals(listOf(Menus.POPUP_FIELD, Menus.DISPLAYED_FIELD).sorted(), memberBlock(Menus.MENU_VIEW).map { it.removeSuffix(";").substringAfterLast(' ') }.sorted())
  }

  @Test
  fun looksUpNoFieldByALiteral() {
    for (file in sources) {
      assertTrue("${file.name} looks a field up by a literal", !Regex("""getDeclaredField\(\s*"""").containsMatchIn(file.readText()))
    }
  }

  @Test
  fun theModuleShipsTheRules() {
    val gradle = File(moduleDir, "build.gradle").readText()
    assertTrue(Regex("""consumerProguardFiles\s+'consumer-rules\.pro'""").containsMatchIn(gradle))
  }
}
