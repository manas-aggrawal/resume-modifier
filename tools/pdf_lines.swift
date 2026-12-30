// Prints the page count, then one line per text line of page 1: "<x>\t<text>",
// where x is the line's left edge in points (used to tell indented bullet
// continuation lines from section/org headers at the left margin).
// Usage: swift tools/pdf_lines.swift <file.pdf>
import PDFKit
let path = CommandLine.arguments[1]
guard let doc = PDFDocument(url: URL(fileURLWithPath: path)), let page = doc.page(at: 0) else {
  FileHandle.standardError.write("cannot open \(path)\n".data(using: .utf8)!)
  exit(1)
}
print("PAGES \(doc.pageCount)")
let all = page.selection(for: page.bounds(for: .mediaBox))
for line in all?.selectionsByLine() ?? [] {
  let text = (line.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
  if text.isEmpty { continue }
  let x = line.bounds(for: page).minX
  print(String(format: "%.1f", x) + "\t" + text)
}
