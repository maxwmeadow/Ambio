import assert from 'node:assert/strict'
import test from 'node:test'
import { unresolvedText } from './infraRoles.ts'

const name = id => ({ 'aws/s3': 'Amazon S3', 'aws/sqs': 'Amazon SQS' })[id] ?? id

test('a few candidates are named', () => {
  assert.equal(unresolvedText({ Candidates: ['aws/s3', 'aws/sqs'] }, name), 'could be Amazon S3, Amazon SQS.')
})

test('many candidates are counted, not listed', () => {
  const many = ['a', 'b', 'c', 'd', 'e', 'f']
  assert.equal(unresolvedText({ Candidates: many }, name), 'could be any of 6 services; it names none of them.')
})

test('no candidates says what the file creates', () => {
  assert.equal(
    unresolvedText({ Candidates: [], Detail: 'creates a location client, which is not a service Ambio knows yet' }, name),
    'creates a location client, which is not a service Ambio knows yet.',
  )
  assert.equal(unresolvedText({ Candidates: null }, name), 'names no service Ambio knows.')
})
