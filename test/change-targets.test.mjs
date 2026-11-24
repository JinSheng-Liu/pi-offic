import test from 'node:test'
import assert from 'node:assert/strict'
import {committedParagraphTargets} from '../server/document/change-targets.mjs'

test('named and character styles expose targets without requiring format replay', () => {
  assert.deepEqual(committedParagraphTargets({operationReceipt:{operations:[
    {scope:'namedStyle',indices:[0,3]}, {scope:'characterStyle',indices:[3,5]},
  ]}}), [0,3,5])
})
test('structural edits never reuse pre-edit paragraph indices', () => {
  assert.deepEqual(committedParagraphTargets({operationReceipt:{operations:[
    {scope:'tabularText',indices:[1,2]}, {scope:'namedStyle',indices:[3]},
  ]}}), [])
  assert.deepEqual(committedParagraphTargets(undefined), [])
})
