package io.github.shadowuta.multica.preview.focus

import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class OfficePreviewTest {
  private val rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  private fun read(kind: String, vararg parts: Pair<String, String>): List<OfficePage> {
    val file = File.createTempFile("office", ".$kind")
    try {
      ZipOutputStream(file.outputStream()).use { zip ->
        for ((name, text) in parts) {
          zip.putNextEntry(ZipEntry(name))
          zip.write(text.toByteArray())
          zip.closeEntry()
        }
      }
      return OfficePreview.read(file, kind)
    } finally { file.delete() }
  }

  @Test fun readsWordParagraphsAndLineBreaks() {
    val document = """<w:document xmlns:w="urn:word"><w:p><w:t>第一段</w:t><w:br/><w:t>B</w:t></w:p><w:p><w:t>第二段</w:t></w:p></w:document>"""
    assertEquals(listOf(OfficePage("正文", "第一段\nB\n第二段")), read("docx", "word/document.xml" to document))
  }

  @Test fun followsPresentationOrderInsteadOfZipEntryNames() {
    val slides = """<p xmlns:r="$rel"><sldId r:id="rB"/><sldId r:id="rA"/></p>"""
    val links = """<Relationships><Relationship Id="rA" Target="slides/slide1.xml"/><Relationship Id="rB" Target="slides/slide4.xml"/></Relationships>"""
    val pages = read("pptx", "ppt/presentation.xml" to slides, "ppt/_rels/presentation.xml.rels" to links,
      "ppt/slides/slide1.xml" to "<p><t>A</t></p>", "ppt/slides/slide4.xml" to "<p><t>B</t></p>")
    assertEquals(listOf(OfficePage("幻灯片 1", "B"), OfficePage("幻灯片 2", "A")), pages)
  }

  @Test fun resolvesSharedInlineAndFormulaCellsWithActualSheetName() {
    val workbook = """<workbook xmlns:r="$rel"><sheet name="预算" r:id="r1"/></workbook>"""
    val links = """<Relationships><Relationship Id="r1" Target="/xl/worksheets/sheet7.xml"/></Relationships>"""
    val sheet = """<worksheet><row><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>北京</t></is></c></row><row><c r="B2"><f>SUM(B1)</f><v>12</v></c></row></worksheet>"""
    val pages = read("xlsx", "xl/workbook.xml" to workbook, "xl/_rels/workbook.xml.rels" to links,
      "xl/sharedStrings.xml" to "<sst><si><r><t>地</t></r><r><t>点</t></r></si></sst>", "xl/worksheets/sheet7.xml" to sheet)
    assertEquals(listOf(OfficePage("预算", "A1  地点    C1  北京\nB2  12")), pages)
  }

  @Test fun rejectsDocumentTypesAndSplitsLongDocuments() {
    assertThrows(IllegalArgumentException::class.java) {
      read("docx", "word/document.xml" to "<!DOCTYPE document><document/>")
    }
    val text = "段".repeat(12000)
    val pages = read("docx", "word/document.xml" to "<p><t>$text</t></p>")
    assertEquals(2, pages.size)
    assertEquals(text, pages.joinToString("") { it.text })
  }
}
