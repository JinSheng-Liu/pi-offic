export function tocHeadingLabel(text, marker) {
  const label = marker?.trim()
  return label ? `${label} ${text}` : text
}

export function tocOutlineWithMarkers(outline, layout, paragraphFragments) {
  const headingIds = new Set(outline.map(heading => heading.blockId))
  const markers = new Map()
  for (const page of layout.pages) {
    for (const { paragraphId, marker } of paragraphFragments(page)) {
      if (headingIds.has(paragraphId) && marker?.ordinal !== undefined && !marker.picture) {
        markers.set(paragraphId, marker.text)
      }
    }
  }
  return outline.map(heading => ({
    ...heading,
    text: tocHeadingLabel(heading.text, markers.get(heading.blockId)),
  }))
}
