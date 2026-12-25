import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { access, chmod, copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const cache = path.join(root, 'node_modules', '.cache', 'ambio-dictation')
const output = path.join(root, 'out', 'dictation')
const sourceRevision = '371b5a7561823ab2bb32142d2751e35e7534727b' // whisper.cpp v1.9.3
const windows = process.platform === 'win32'
const extension = windows ? '.exe' : ''
const binary = 'whisper-cli' + extension
const resources = [
  {
    name: 'ggml-base-q5_1.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base-q5_1.bin',
    sha256: '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898',
  },
  {
    name: 'ggml-silero-v5.1.2.bin',
    url: 'https://huggingface.co/ggml-org/whisper-vad/resolve/9ffd54a1e1ee413ddf265af9913beaf518d1639b/ggml-silero-v5.1.2.bin',
    sha256: '29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf',
  },
]
const sourceArchive = {
  name: `whisper-${sourceRevision}.tar.gz`,
  url: `https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/${sourceRevision}`,
  sha256: '89051d8fca516a3ad1f5c2f8f9d2fccb089afbaec338fca3f8731999babc6f81',
}

async function matches(file, expected) {
  try {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file)) hash.update(chunk)
    return hash.digest('hex') === expected
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return false
  }
}

// The model is large and hosts sometimes drop the connection part way; a
// release build should not fail on one dropped transfer.
async function download(asset, attempts = 4) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await downloadOnce(asset)
    } catch (error) {
      if (attempt >= attempts || /Checksum mismatch/.test(String(error?.message))) throw error
      console.warn(`Download of ${asset.name} failed (${error?.cause?.message ?? error?.message}); retrying (${attempt + 1}/${attempts}).`)
      await new Promise(resolve => setTimeout(resolve, 5_000 * attempt))
    }
  }
}

async function downloadOnce(asset) {
  const target = path.join(cache, asset.name)
  if (await matches(target, asset.sha256)) return target
  const partial = target + '.' + process.pid + '.partial'
  try {
    const response = await fetch(asset.url, { signal: AbortSignal.timeout(180_000) })
    if (!response.ok || !response.body) throw new Error(`Could not download ${asset.name} (HTTP ${response.status}).`)
    await pipeline(Readable.fromWeb(response.body), createWriteStream(partial))
    if (!await matches(partial, asset.sha256)) throw new Error(`Checksum mismatch for ${asset.name}.`)
    await rename(partial, target)
    return target
  } finally {
    await rm(partial, { force: true })
  }
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} failed (exit ${result.status}).`)
}

async function isCopyOf(from, to) {
  try {
    const [source, copy] = await Promise.all([stat(from), stat(to)])
    return source.size === copy.size && copy.mtimeMs >= source.mtimeMs
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return false
  }
}

async function bundle(built, bundled) {
  const partial = bundled + '.' + process.pid + '.partial'
  await copyFile(built, partial)
  await chmod(partial, 0o755)
  await rename(partial, bundled)
}

function onPath(name) {
  const seen = new Set()
  return (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
    .map(dir => path.join(dir, name))
    .filter(file => existsSync(file) && !seen.has(file.toLowerCase()) && seen.add(file.toLowerCase()))
}

// ggml's CPU backend calls Windows 10 thread APIs that older MinGW headers
// (TDM-GCC 10, for one) lack. Rather than build with whichever gcc PATH lists
// first, use the first one - or $CC - whose headers compile those calls.
const windowsApiProbe = `#include <windows.h>
int main(void) {
  THREAD_POWER_THROTTLING_STATE t = { THREAD_POWER_THROTTLING_CURRENT_VERSION, THREAD_POWER_THROTTLING_EXECUTION_SPEED, 0 };
  return SetThreadInformation(GetCurrentThread(), ThreadPowerThrottling, &t, sizeof t) ? 0 : 1;
}
`

async function toolchain() {
  if (spawnSync('cmake', ['--version'], { stdio: 'ignore' }).error) {
    throw new Error('Dictation needs CMake to build whisper.cpp; install it (https://cmake.org/download/) and open a new terminal.')
  }
  if (!windows) return []
  const probe = path.join(cache, 'windows-api-probe.c')
  await writeFile(probe, windowsApiProbe)
  const wanted = process.env.CC
  const candidates = !wanted ? onPath('gcc.exe') : path.isAbsolute(wanted) ? [wanted] : onPath(path.extname(wanted) ? wanted : wanted + '.exe')
  for (const gcc of candidates) {
    if (spawnSync(gcc, ['-fsyntax-only', '-D_WIN32_WINNT=0x0A00', probe], { stdio: 'ignore' }).status !== 0) continue
    const bin = path.dirname(gcc)
    const make = path.join(bin, 'mingw32-make.exe')
    return [
      `-DCMAKE_C_COMPILER=${gcc}`,
      `-DCMAKE_CXX_COMPILER=${process.env.CXX ?? path.join(bin, 'g++.exe')}`,
      ...(existsSync(make) ? [`-DCMAKE_MAKE_PROGRAM=${make}`] : []),
    ]
  }
  throw new Error(
    `Dictation needs a MinGW-w64 gcc with current Windows headers; ${candidates.length ? `none of ${candidates.join(', ')} has them` : 'no gcc is on PATH'}. ` +
    'Install one (winget install BrechtSanders.WinLibs.POSIX.UCRT) and open a new terminal, or point CC at it.')
}

const source = path.join(cache, `whisper.cpp-${sourceRevision}`)
const flags = [
  '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_SHARED_LIBS=OFF',
  '-DWHISPER_BUILD_TESTS=OFF', '-DWHISPER_BUILD_SERVER=OFF',
  '-DGGML_NATIVE=OFF', '-DGGML_METAL=OFF', '-DGGML_OPENMP=OFF',
  ...(windows ? ['-G', 'MinGW Makefiles', '-DCMAKE_EXE_LINKER_FLAGS=-static'] : []),
]
const x64Features = ['SSE42', 'AVX', 'AVX2', 'BMI2', 'FMA', 'F16C']
const variants = process.arch === 'x64' ? ['baseline', 'avx2'] : ['baseline']

await mkdir(cache, { recursive: true })
await mkdir(output, { recursive: true })
const downloads = resources.map(async asset => {
  const destination = path.join(output, asset.name)
  if (!await matches(destination, asset.sha256)) await copyFile(await download(asset), destination)
})
let compilers
const engine = async () => {
  for (const variant of variants) {
    const build = path.join(cache, `build-${process.platform}-${process.arch}${variant === 'avx2' ? '-avx2' : ''}`)
    const bundled = path.join(output, variant === 'avx2' ? 'whisper-cli-avx2' + extension : binary)
    const cpuFlags = x64Features.map(name => `-DGGML_${name}=${variant === 'avx2' ? 'ON' : 'OFF'}`)
    const stamp = JSON.stringify({ sourceRevision, flags, cpuFlags })
    const stampPath = path.join(build, 'engine.json')
    // A finished engine is only copied: a new worktree or CI runner has an
    // empty out folder, and compiling whisper.cpp takes a minute or more.
    const built = path.join(build, 'bin', binary)
    const compiled = await readFile(stampPath, 'utf8').catch(() => '') === stamp
      && await access(built).then(() => true, () => false)
    if (compiled) {
      if (!await isCopyOf(built, bundled)) await bundle(built, bundled)
      continue
    }
    if (!await access(path.join(source, 'CMakeLists.txt')).then(() => true, () => false)) {
      // Windows' own bsdtar: Git Bash's GNU tar, when first on PATH, reads
      // "C:\..." as a remote host and fails.
      run(windows ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xf', await download(sourceArchive), '-C', cache])
    }
    // CMake keeps the compiler it first configured a build folder with, so a
    // folder configured with another toolchain starts over.
    const tools = await (compilers ??= toolchain())
    const toolsPath = path.join(build, 'toolchain.json')
    if (await readFile(toolsPath, 'utf8').catch(() => '') !== JSON.stringify(tools)) {
      await rm(build, { recursive: true, force: true })
      await mkdir(build, { recursive: true })
      await writeFile(toolsPath, JSON.stringify(tools))
    }
    run('cmake', ['-S', source, '-B', build, ...flags, ...tools, ...cpuFlags])
    run('cmake', ['--build', build, '--target', 'whisper-cli', '--parallel', '4'])
    await bundle(built, bundled)
    await writeFile(stampPath, stamp)
  }
}
await Promise.all([...downloads, engine()])
await copyFile(path.join(root, 'scripts', 'licenses', 'dictation-MIT.txt'), path.join(output, 'LICENSE.txt'))
console.log('Bundled offline Whisper dictation and speech detection.')
