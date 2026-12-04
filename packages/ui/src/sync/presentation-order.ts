import type { Unzipped } from "fflate"
import { decodeXml, relationshipsPath, resolveArchivePath, xml } from "./document-attachments"

// SuperWagie's own, kept when the sync layer took upstream 2.8.2 (step 13). Upstream's extractPptx lists slides by
// their file number; this reads the order from ppt/presentation.xml and checks the namespaces that order rests
// on, so a deck whose slides were reordered, or whose parts are named without numbers, reads in its own order
// and a malformed one fails closed. A package without the ordering parts keeps the file-number scan.

type OrderingElement = {
  name: string
  attributes: Map<string, string>
  children: OrderingElement[]
}

function invalidPresentation(): never { throw new Error("Document contains invalid presentation ordering metadata") }

// Ordering metadata grants authority over which parts belong to the deck. Check
// complete XML structure here; a partial regex match cannot establish that order.
const parseOrderingXml = (source: string): OrderingElement => {
  const stack: OrderingElement[] = []
  let root: OrderingElement | undefined
  let end = 0
  const tokens = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/?[A-Za-z_][\w.:-]*(?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*\/?>/y
  const validText = (text: string): boolean => !text.includes("<")
    && !text.replace(/&(?:lt|gt|quot|apos|amp|#\d+|#x[0-9a-fA-F]+);/g, "").includes("&")
  while (end < source.length) {
    const start = source.indexOf("<", end)
    if (start === -1) break
    const text = source.slice(end, start)
    if (!validText(text) || (stack.length === 0 && text.trim() !== "")) invalidPresentation()
    // Sticky matching attempts the next token once. An unterminated comment,
    // PI, CDATA or tag cannot restart matching at later opening delimiters.
    tokens.lastIndex = start
    const token = tokens.exec(source)
    if (!token) invalidPresentation()
    const tag = token[0]
    end = tokens.lastIndex
    if (tag.startsWith("<!--")) {
      if (tag.slice(4, -3).includes("--")) invalidPresentation()
      continue
    }
    if (tag.startsWith("<?")) continue
    if (tag.startsWith("<![CDATA[")) {
      if (stack.length === 0) invalidPresentation()
      continue
    }
    const name = tag.match(/^<\/?([A-Za-z_][\w.:-]*)/)?.[1]
    if (!name) invalidPresentation()
    if (tag.startsWith("</")) {
      if (!/^<\/[A-Za-z_][\w.:-]*\s*>$/.test(tag) || stack.pop()?.name !== name) invalidPresentation()
      continue
    }
    const attributes = new Map<string, string>()
    for (const item of tag.matchAll(/\s+([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const value = item[2] ?? item[3] ?? ""
      if (attributes.has(item[1]) || !validText(value)) invalidPresentation()
      attributes.set(item[1], decodeXml(value))
    }
    const element: OrderingElement = { name, attributes, children: [] }
    const parent = stack.at(-1)
    if (parent) parent.children.push(element)
    else if (root) invalidPresentation()
    else root = element
    if (!tag.endsWith("/>")) stack.push(element)
  }
  if (source.slice(end).trim() !== "" || stack.length > 0 || !root) invalidPresentation()
  return root
}

const orderingName = (element: OrderingElement): string => element.name.slice(element.name.lastIndexOf(":") + 1)
const orderingNamespace = (element: OrderingElement, ancestors: OrderingElement[], name = element.name): string | undefined => {
  const separator = name.indexOf(":")
  if (separator !== name.lastIndexOf(":")) return
  const declaration = separator === -1 ? "xmlns" : `xmlns:${name.slice(0, separator)}`
  // Ordering elements have at most 2 ancestors. Resolve only these authority
  // boundaries, without copying namespace maps for the entire XML tree.
  return [element, ...ancestors].find((owner) => owner.attributes.has(declaration))?.attributes.get(declaration)
}
const OFFICE_PRESENTATION_NAMESPACES = new Set([
  "http://schemas.openxmlformats.org/presentationml/2006/main",
  "http://purl.oclc.org/ooxml/presentationml/main",
])
const PACKAGE_RELATIONSHIP_NAMESPACE = "http://schemas.openxmlformats.org/package/2006/relationships"
const OFFICE_RELATIONSHIP_NAMESPACES = new Set([
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  "http://purl.oclc.org/ooxml/officeDocument/relationships",
])

export const presentationSlidePaths = (archive: Unzipped, legacyPaths: readonly string[]): string[] => {
  const presentationPath = "ppt/presentation.xml"
  const relsPath = relationshipsPath(presentationPath)
  if (!(presentationPath in archive) && !(relsPath in archive)) {
    // Minimal packages without either ordering part retain the legacy scan.
    return [...legacyPaths]
  }
  if (!(presentationPath in archive)) invalidPresentation()
  const presentation = parseOrderingXml(xml(archive, presentationPath))
  if (orderingName(presentation) !== "presentation" || !OFFICE_PRESENTATION_NAMESPACES.has(orderingNamespace(presentation, []) ?? "")) invalidPresentation()
  const lists = presentation.children.filter((child) => orderingName(child) === "sldIdLst")
  if (lists.length > 1 || lists.some((list) => !OFFICE_PRESENTATION_NAMESPACES.has(orderingNamespace(list, [presentation]) ?? ""))) invalidPresentation()
  const slides = lists[0]?.children ?? []
  if (!(relsPath in archive)) {
    if (slides.length > 0) invalidPresentation()
    return []
  }
  const relationships = parseOrderingXml(xml(archive, relsPath))
  if (orderingName(relationships) !== "Relationships" || orderingNamespace(relationships, []) !== PACKAGE_RELATIONSHIP_NAMESPACE) invalidPresentation()
  const targets = new Map<string, OrderingElement>()
  for (const relationship of relationships.children) {
    const id = relationship.attributes.get("Id")
    if (orderingName(relationship) !== "Relationship" || orderingNamespace(relationship, [relationships]) !== PACKAGE_RELATIONSHIP_NAMESPACE
      || relationship.children.length > 0 || !id || targets.has(id)
      || !relationship.attributes.get("Target") || !relationship.attributes.get("Type")) invalidPresentation()
    targets.set(id, relationship)
  }
  const seen = new Set<string>()
  const slideIds = new Set<string>()
  return slides.map((slide) => {
    const relationshipIds = Array.from(slide.attributes).filter(([name]) => {
      const prefix = name.match(/^([^:]+):id$/)?.[1]
      if (!prefix) return false
      return OFFICE_RELATIONSHIP_NAMESPACES.has(orderingNamespace(slide, [...lists, presentation], name) ?? "")
    })
    const id = relationshipIds[0]?.[1]
    const slideId = slide.attributes.get("id")
    if (orderingName(slide) !== "sldId" || !OFFICE_PRESENTATION_NAMESPACES.has(orderingNamespace(slide, [...lists, presentation]) ?? "")
      || slide.children.length > 0 || relationshipIds.length !== 1 || !id || seen.has(id) || !slideId || slideIds.has(slideId)) invalidPresentation()
    seen.add(id)
    slideIds.add(slideId)
    const relationship = targets.get(id)
    const target = relationship?.attributes.get("Target")
    const type = relationship?.attributes.get("Type")
    const mode = relationship?.attributes.get("TargetMode")
    if (!target || !type || !Array.from(OFFICE_RELATIONSHIP_NAMESPACES).some((namespace) => type === `${namespace}/slide`) || (mode !== undefined && mode !== "Internal")) invalidPresentation()
    if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(target)) invalidPresentation()
    const path = resolveArchivePath(presentationPath, target)
    if (!path || !(path in archive)) invalidPresentation()
    return path
  })
}
