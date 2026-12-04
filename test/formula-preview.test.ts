import assert from 'node:assert/strict'
import test from 'node:test'
import { linearEquationWidths, layoutLinearEquation } from '../src/lib/native-linear-equation.ts'

test('table measurement leaves space for a formula number without clipping the equation', () => {
  const equation = { text: 'alpha + beta + gamma + delta', color: '808080', align: 'left' }
  const style = { fontSizePt: 12, fontFamily: 'Cambria Math' }
  const measure = text => text.length * 6
  const widths = linearEquationWidths(equation, style, measure)
  assert.deepEqual(widths, { minimum: 38, maximum: equation.text.length * 6 + 2 })
  const width = 100 - measure('(5.1)')
  assert.ok(widths.minimum <= width && widths.maximum > width)
  const geometry = layoutLinearEquation(equation, style, measure, () => ({ height: 13, baseline: 10 }), width,
    (x, y, width, height) => ({ x, y, width, height }))
  assert.equal(geometry.items.map(item => item.text).join(''), equation.text)
  assert.ok(geometry.box.width <= width && geometry.box.height > 13)
})
