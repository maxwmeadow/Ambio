import assert from 'node:assert/strict'
import test from 'node:test'
import { DICTATION_MAX_SAMPLES, DICTATION_SAMPLE_RATE } from './dictation.ts'
import { DictationRecording, quietestCut } from './dictationRecording.ts'

const seconds = count => count * DICTATION_SAMPLE_RATE
const speech = length => new Int16Array(length).fill(5_000)
const settle = () => new Promise(resolve => setImmediate(resolve))

test('a full segment is cut in its quietest moment', () => {
  const samples = speech(DICTATION_MAX_SAMPLES)
  samples.fill(0, seconds(5), seconds(6)) // Too early to end a segment.
  samples.fill(10, seconds(20), seconds(21))
  const cut = quietestCut(samples)
  assert.ok(cut > seconds(20) && cut < seconds(21), String(cut))
})

test('a recording of several minutes reaches the decoder whole, in bounded segments', async () => {
  const decoded = []
  let previewed = 0
  const recording = new DictationRecording({
    preview: async samples => { previewed = Math.max(previewed, samples.length); return 'live' },
    transcribe: async samples => { decoded.push(samples); return `part${decoded.length}` },
  }, () => {})
  // Every sample is numbered, so a lost, repeated or reordered one shows.
  let next = 0
  for (let sent = 0; sent < seconds(300); sent += 2_048) {
    recording.append(Int16Array.from({ length: 2_048 }, () => next++ % 30_000))
    if (sent % seconds(1) < 2_048) await settle()
  }
  const { text, failure } = await recording.finish()
  assert.equal(failure, undefined)
  assert.ok(decoded.length > 10)
  assert.ok(decoded.every(samples => samples.length <= DICTATION_MAX_SAMPLES))
  assert.ok(previewed > 0 && previewed <= DICTATION_MAX_SAMPLES)
  assert.equal(text, decoded.map((_, index) => `part${index + 1}`).join(' '))
  let at = 0
  for (const samples of decoded) for (const sample of samples) if (sample !== at++ % 30_000) assert.fail(`sample ${at - 1}`)
  assert.equal(at, next)
})

test('live words follow the finished segments and give way to their final decode', async () => {
  const shown = []
  let release
  const recording = new DictationRecording({
    preview: async () => 'rough',
    transcribe: () => new Promise(resolve => { release = resolve }),
  }, text => shown.push(text))
  recording.append(speech(seconds(2)))
  await settle()
  assert.equal(recording.text, 'rough')
  recording.append(speech(DICTATION_MAX_SAMPLES))
  assert.equal(recording.text, 'rough')
  release('Final.')
  await settle()
  recording.append(speech(seconds(2)))
  await settle()
  assert.equal(shown.at(-1), 'Final. rough')
  recording.stop()
})

test('a segment that cannot be decoded is retried, then keeps its live words', async () => {
  let calls = 0
  const flaky = new DictationRecording({ preview: async () => '', transcribe: async () => { if (++calls === 1) throw new Error('busy'); return 'heard' } }, () => {})
  flaky.append(speech(seconds(1)))
  assert.deepEqual(await flaky.finish(), { text: 'heard', failure: undefined })

  const error = new Error('broken')
  const broken = new DictationRecording({ preview: async () => 'live words', transcribe: async () => { throw error } }, () => {})
  broken.append(speech(seconds(2)))
  await settle()
  assert.deepEqual(await broken.finish(), { text: 'live words', failure: { error } })
})

test('a stopped recording ignores late words, and scripts without spaces join without one', async () => {
  let release
  const shown = []
  const stopped = new DictationRecording({ preview: () => new Promise(resolve => { release = resolve }), transcribe: async () => 'no' }, text => shown.push(text))
  stopped.append(speech(seconds(2)))
  stopped.stop()
  release('late')
  await settle()
  assert.deepEqual(shown, [])

  const parts = ['你好。', '世界', 'ok']
  const mixed = new DictationRecording({ preview: async () => '', transcribe: async () => parts.shift() }, () => {})
  mixed.append(speech(seconds(60)))
  assert.equal((await mixed.finish()).text, '你好。世界 ok')
})
