export function tocHeadingLabel(text: string, marker?: string): string {
  const label = marker?.trim()
  return label ? `${label} ${text}` : text
}

export function tocOutlineWithMarkers<T extends { blockId: string; text: string }>(
  outline: T[],
  layout: { pages: any[] },
  paragraphFragments: (page: any) => Array<{ paragraphId: string; marker?: { ordinal?: number; picture?: unknown; text?: string } }>,
): T[] {
  const headingIds = new Set(outline.map((heading) => heading.blockId))
  const markers = new Map<string, string | undefined>()
  for (const page of layout.pages) {
    for (const { paragraphId, marker } of paragraphFragments(page)) {
      if (headingIds.has(paragraphId) && marker?.ordinal !== undefined && !marker.picture) {
        markers.set(paragraphId, marker.text)
      }
    }
  }
  return outline.map((heading) => ({
    ...heading,
    text: tocHeadingLabel(heading.text, markers.get(heading.blockId)),
  }))
}
