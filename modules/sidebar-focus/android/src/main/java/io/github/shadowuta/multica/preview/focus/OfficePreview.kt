package io.github.shadowuta.multica.preview.focus

import java.io.ByteArrayOutputStream
import java.io.File
import java.net.URI
import java.util.zip.ZipFile
import javax.xml.parsers.SAXParserFactory
import org.xml.sax.Attributes
import org.xml.sax.SAXException
import org.xml.sax.helpers.DefaultHandler

internal data class OfficePage(val title: String, val text: String)

// Read only text-bearing OOXML parts. Images, macros, and external relationships are never opened.
internal class OfficePreview(private val zip: ZipFile) {
  private var remaining = 24 * 1024 * 1024
  private var characters = 0
  private val pages = mutableListOf<OfficePage>()

  private fun xml(part: String, start: (String, Attributes) -> Unit = { _, _ -> },
                  end: (String) -> Unit = {}, text: (String) -> Unit = {}) {
    val entry = requireNotNull(zip.getEntry(part))
    val limit = minOf(remaining, 8 * 1024 * 1024)
    require(entry.size in 0..limit.toLong())
    val data = zip.getInputStream(entry).use { input ->
      val out = ByteArrayOutputStream()
      val block = ByteArray(8192)
      while (true) {
        val n = input.read(block)
        if (n < 0) break
        require(out.size() + n <= limit)
        out.write(block, 0, n)
      }
      out.toByteArray()
    }
    remaining -= data.size
    // OOXML producers normally emit UTF-8, but both UTF-16 byte orders are legal.
    val encoding = when {
      data.take(2) == listOf(0xff.toByte(), 0xfe.toByte()) || data.getOrNull(1) == 0.toByte() -> Charsets.UTF_16LE
      data.take(2) == listOf(0xfe.toByte(), 0xff.toByte()) || data.getOrNull(0) == 0.toByte() -> Charsets.UTF_16BE
      else -> Charsets.UTF_8
    }
    val source = data.toString(encoding)
    require(!source.contains("<!DOCTYPE", ignoreCase = true) && !source.contains("<!ENTITY", ignoreCase = true))
    val reader = SAXParserFactory.newInstance().apply { isNamespaceAware = true }.newSAXParser().xmlReader
    val handler = object : DefaultHandler() {
      override fun resolveEntity(publicId: String?, systemId: String?) = throw SAXException("External references are disabled")
      override fun startElement(uri: String, local: String, qName: String, attrs: Attributes) = start(local, attrs)
      override fun endElement(uri: String, local: String, qName: String) = end(local)
      override fun characters(ch: CharArray, offset: Int, length: Int) = text(String(ch, offset, length))
    }
    reader.entityResolver = handler
    reader.contentHandler = handler
    reader.parse(org.xml.sax.InputSource(source.removePrefix("\uFEFF").reader()))
  }

  private fun add(title: String, body: String) {
    val content = body.trimEnd()
    characters += content.length
    require(characters <= 600_000)
    if (content.isEmpty()) pages.add(OfficePage(title, ""))
    else {
      var offset = 0
      while (offset < content.length) {
        var boundary = minOf(content.length, offset + 8000)
        if (boundary < content.length) {
          val line = content.lastIndexOf('\n', boundary)
          if (line > offset) boundary = line + 1
          else if (content[boundary].isLowSurrogate()) boundary--
        }
        pages.add(OfficePage(title, content.substring(offset, boundary)))
        offset = boundary
      }
    }
    require(pages.size <= 500)
  }

  private fun paragraphs(part: String): String {
    val out = StringBuilder()
    var collecting = false
    xml(part, { name, _ ->
      when (name) { "t" -> collecting = true; "br", "cr" -> out.append('\n'); "tab" -> out.append('\t') }
    }, { name ->
      when (name) { "t" -> collecting = false; "p" -> out.append('\n') }
    }, { value -> if (collecting) { out.append(value); require(out.length <= 600_000) } })
    return out.toString()
  }

  private fun parts(base: String, manifest: String, element: String, folder: String): List<Pair<String, String>> {
    val targets = mutableMapOf<String, String>()
    xml("$base/_rels/$manifest.rels", { name, attrs ->
      if (name == "Relationship" && attrs.getValue("TargetMode") != "External") {
        val target = URI("/$base/$manifest").resolve(attrs.getValue("Target")).normalize()
        if (target.scheme == null && target.authority == null && target.path.startsWith("/$base/$folder/"))
          targets[attrs.getValue("Id")] = target.path.removePrefix("/")
      }
    })
    val result = mutableListOf<Pair<String, String>>()
    xml("$base/$manifest", { name, attrs ->
      if (name == element) {
        val attr = (0 until attrs.length).firstOrNull { attrs.getLocalName(it) == "id" && attrs.getURI(it).endsWith("/relationships") }
        val target = attr?.let { targets[attrs.getValue(it)] }
        require(target != null && result.size < 500)
        result.add((attrs.getValue("name") ?: "") to target)
      }
    })
    return result
  }

  private fun spreadsheet() {
    val shared = mutableListOf<String>()
    if (zip.getEntry("xl/sharedStrings.xml") != null) {
      val value = StringBuilder()
      var inside = false
      xml("xl/sharedStrings.xml", { name, _ ->
        if (name == "si") value.clear()
        if (name == "t") inside = true
      }, { name ->
        if (name == "t") inside = false
        if (name == "si") { require(shared.size < 100_000); shared.add(value.toString()) }
      }, { if (inside) value.append(it) })
    }
    for ((title, part) in parts("xl", "workbook.xml", "sheet", "worksheets")) {
      val lines = StringBuilder()
      val value = StringBuilder()
      val formula = StringBuilder()
      var field = ""
      var ref = ""
      var type = ""
      xml(part, { name, attrs ->
        when (name) {
          "c" -> { ref = attrs.getValue("r") ?: ""; type = attrs.getValue("t") ?: ""; value.clear(); formula.clear() }
          "v", "t", "f" -> field = name
        }
      }, { name ->
        if (name == field) field = ""
        if (name == "c") {
          val raw = value.toString()
          val display = when {
            type == "s" -> raw.toIntOrNull()?.let { shared.getOrNull(it) } ?: ""
            type == "b" -> if (raw == "1") "TRUE" else "FALSE"
            raw.isEmpty() && formula.isNotEmpty() -> "=$formula"
            else -> raw
          }
          if (display.isNotEmpty()) {
            if (lines.isNotEmpty() && lines.last() != '\n') lines.append("    ")
            lines.append(ref).append("  ").append(display)
            require(lines.length <= 600_000)
          }
        }
        if (name == "row" && lines.isNotEmpty() && lines.last() != '\n') lines.append('\n')
      }, { if (field == "f") formula.append(it) else if (field == "v" || field == "t") value.append(it) })
      add(title, lines.toString())
    }
  }

  private fun read(format: String): List<OfficePage> {
    when (format) {
      "docx" -> add("正文", paragraphs("word/document.xml"))
      "pptx" -> parts("ppt", "presentation.xml", "sldId", "slides").forEachIndexed { index, part ->
        add("幻灯片 " + (index + 1), paragraphs(part.second))
      }
      "xlsx" -> spreadsheet()
      else -> error("Unsupported Office file")
    }
    return pages.ifEmpty { listOf(OfficePage("文档", "")) }
  }

  companion object {
    fun read(file: File, format: String): List<OfficePage> = ZipFile(file).use { OfficePreview(it).read(format) }
  }
}
