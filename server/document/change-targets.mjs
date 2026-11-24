// Only these operations preserve paragraph order. Structural edits need new anchors.
export function committedParagraphTargets(validation) {
  const operations = validation?.operationReceipt?.operations || []
  if (!operations.length || operations.some(op => !['namedStyle', 'characterStyle', 'indices', 'text'].includes(op.scope))) return []
  return [...new Set(operations.flatMap(op => op.indices || []))]
    .filter(index => Number.isInteger(index) && index >= 0)
}
