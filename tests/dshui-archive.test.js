'use strict'
// .dshui 归档工具（readDshui / packDshui / CLI）的零依赖测试。
// 只用 Node 内置 node:test + node:assert；ZIP 夹具全部在内存中构造，CLI 只写临时目录。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')

const archiveReady = import('../packages/plugin/dshui-archive.mjs')
const cliReady = import('../scripts/dshui.mjs')

const MAX_ARCHIVE_SIZE = 512 * 1024
const MAX_JSON_SIZE = 256 * 1024

function crc32(buffer) {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  let crc = 0xffffffff
  for (let index = 0; index < buffer.length; index += 1) {
    crc = table[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function sampleParts() {
  return {
    manifest: {
      name: '示例页面',
      extensionId: 'demo.test:panel',
      version: '1.0.0',
      nested: { list: [1, true, null, '文本'] },
    },
    page: {
      meta: { title: '示例', id: 'overview' },
      body: { type: 'Text', text: '你好，世界' },
    },
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/**
 * 在内存中构造标准 ZIP，允许逐项改写本地头/中央目录字段以覆盖负例。
 * 默认只生成普通 store/deflate 条目；物理本地记录始终按顺序连续排列。
 */
function buildZip(entries, options = {}) {
  const parts = []
  const centralParts = []
  let offset = 0
  for (const entry of entries) {
    const nameBytes = entry.nameBytes === undefined
      ? Buffer.from(entry.name || '', 'utf8')
      : Buffer.from(entry.nameBytes)
    const data = entry.data === undefined
      ? Buffer.alloc(0)
      : Buffer.isBuffer(entry.data)
        ? entry.data
        : Buffer.from(String(entry.data), 'utf8')
    const method = entry.method === undefined ? 0 : entry.method
    let compressed
    if (entry.compressedData !== undefined) {
      compressed = Buffer.from(entry.compressedData)
    } else if (method === 8) {
      compressed = zlib.deflateRawSync(data)
    } else {
      compressed = data
    }
    const crc = entry.crc === undefined ? crc32(data) : entry.crc
    const compressedSize = entry.compressedSize === undefined ? compressed.length : entry.compressedSize
    const uncompressedSize = entry.uncompressedSize === undefined ? data.length : entry.uncompressedSize
    const flags = entry.flags === undefined ? 0x0800 : entry.flags
    const versionNeeded = entry.versionNeeded === undefined ? 20 : entry.versionNeeded
    const versionMadeBy = entry.versionMadeBy === undefined ? 20 : entry.versionMadeBy
    const externalAttrs = entry.externalAttrs === undefined ? 0 : entry.externalAttrs
    const localOffset = entry.localOffset === undefined ? offset : entry.localOffset
    const localVersionNeeded = entry.localVersionNeeded === undefined ? versionNeeded : entry.localVersionNeeded
    const localFlags = entry.localFlags === undefined ? flags : entry.localFlags
    const localMethod = entry.localMethod === undefined ? method : entry.localMethod
    const localCrc = entry.localCrc === undefined ? crc : entry.localCrc
    const localCompressedSize = entry.localCompressedSize === undefined ? compressedSize : entry.localCompressedSize
    const localUncompressedSize = entry.localUncompressedSize === undefined ? uncompressedSize : entry.localUncompressedSize
    const localNameBytes = entry.localNameBytes === undefined ? nameBytes : Buffer.from(entry.localNameBytes)
    const localExtra = entry.localExtra === undefined ? Buffer.alloc(0) : Buffer.from(entry.localExtra)
    const centralExtra = entry.centralExtra === undefined ? Buffer.alloc(0) : Buffer.from(entry.centralExtra)
    const centralComment = entry.centralComment === undefined ? Buffer.alloc(0) : Buffer.from(entry.centralComment)
    const diskStart = entry.diskStart === undefined ? 0 : entry.diskStart

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(localVersionNeeded, 4)
    local.writeUInt16LE(localFlags, 6)
    local.writeUInt16LE(localMethod, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0x0021, 12)
    local.writeUInt32LE(localCrc, 14)
    local.writeUInt32LE(localCompressedSize, 18)
    local.writeUInt32LE(localUncompressedSize, 22)
    local.writeUInt16LE(localNameBytes.length, 26)
    local.writeUInt16LE(localExtra.length, 28)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(versionMadeBy, 4)
    central.writeUInt16LE(versionNeeded, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0x0021, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compressedSize, 20)
    central.writeUInt32LE(uncompressedSize, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt16LE(centralExtra.length, 30)
    central.writeUInt16LE(centralComment.length, 32)
    central.writeUInt16LE(diskStart, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(externalAttrs, 38)
    central.writeUInt32LE(localOffset, 42)

    parts.push(local, localNameBytes, localExtra, compressed)
    centralParts.push(central, nameBytes, centralExtra, centralComment)
    offset += 30 + localNameBytes.length + localExtra.length + compressed.length
  }

  const centralDirectory = Buffer.concat(centralParts)
  const cdOffset = options.cdOffset === undefined ? offset : options.cdOffset
  const cdSize = options.cdSize === undefined ? centralDirectory.length : options.cdSize
  const totalEntries = options.totalEntries === undefined ? entries.length : options.totalEntries
  const entriesOnDisk = options.entriesOnDisk === undefined ? totalEntries : options.entriesOnDisk
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(options.diskNumber === undefined ? 0 : options.diskNumber, 4)
  eocd.writeUInt16LE(options.cdDisk === undefined ? 0 : options.cdDisk, 6)
  eocd.writeUInt16LE(entriesOnDisk, 8)
  eocd.writeUInt16LE(totalEntries, 10)
  eocd.writeUInt32LE(cdSize, 12)
  eocd.writeUInt32LE(cdOffset, 16)
  const comment = options.comment === undefined ? Buffer.alloc(0) : Buffer.from(options.comment)
  eocd.writeUInt16LE(comment.length, 20)
  return Buffer.concat([...parts, centralDirectory, eocd, comment])
}

function zipEntries(manifestText, pageText) {
  const entries = [
    { name: 'manifest.json', data: manifestText },
    { name: 'pages/main.json', data: pageText },
  ]
  return entries
}

function expectArchiveError(fn, pattern, code) {
  assert.throws(fn, error => {
    assert.equal(error && error.name, 'DshuiArchiveError')
    if (code !== undefined) assert.equal(error.code, code)
    assert.match(error.message, /[\u4e00-\u9fff]/, '错误提示应为中文')
    if (pattern !== undefined) assert.match(error.message, pattern)
    return true
  })
}

function makeTemp(t, prefix = 'dshui-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2), 'utf8')
}

function makeBundleAt(base, name, parts = sampleParts()) {
  const dir = path.join(base, name)
  writeJson(path.join(dir, 'manifest.json'), parts.manifest)
  writeJson(path.join(dir, 'pages', 'main.json'), parts.page)
  return dir
}

async function runCli(args) {
  const { runCli: invoke } = await cliReady
  let stdout = ''
  let stderr = ''
  const status = await invoke(args, {
    stdout: { write(chunk) { stdout += String(chunk) } },
    stderr: { write(chunk) { stderr += String(chunk) } },
  })
  return { status, stdout, stderr }
}

// ===========================================================================
// 一、正向：打包、解包、store/deflate、可选 pages/ 空目录
// ===========================================================================

test('packDshui/readDshui：合法 JSON 对象可往返，输出标准 ZIP，可读 store/deflate 与可选 pages/ 空目录', async () => {
  const { readDshui, packDshui } = await archiveReady
  const parts = sampleParts()

  const packed = packDshui(parts)
  assert.ok(Buffer.isBuffer(packed))
  assert.equal(packed.readUInt32LE(0), 0x04034b50)
  assert.equal(packed.readUInt32LE(packed.length - 22), 0x06054b50)
  assert.deepEqual(readDshui(packed), parts)
  assert.deepEqual(readDshui(packed), parts, '多次读取应得到相同结果')
  assert.deepEqual(readDshui(new Uint8Array(packed)), parts, 'Uint8Array 也可读取')
  assert.deepEqual(packDshui(parts), packed, '相同输入应生成确定性归档')

  const emptyObjects = { manifest: {}, page: {} }
  assert.deepEqual(readDshui(packDshui(emptyObjects)), emptyObjects)

  const manifestText = JSON.stringify(parts.manifest)
  const pageText = JSON.stringify(parts.page)
  const storeZip = buildZip(zipEntries(manifestText, pageText))
  assert.deepEqual(readDshui(storeZip), parts, '应兼容 store 条目')

  const deflateZip = buildZip([
    { name: 'manifest.json', data: manifestText, method: 8 },
    { name: 'pages/main.json', data: pageText, method: 8 },
  ])
  assert.deepEqual(readDshui(deflateZip), parts, '应兼容 deflate 条目')

  const withDirZip = buildZip([
    { name: 'manifest.json', data: manifestText, externalAttrs: ((0o100644 << 16) >>> 0) },
    { name: 'pages/', data: '', method: 0, externalAttrs: 0x10 },
    { name: 'pages/main.json', data: pageText, externalAttrs: ((0o100644 << 16) >>> 0) },
  ], { comment: '标准 ZIP 注释可忽略' })
  assert.deepEqual(readDshui(withDirZip), parts, '应允许空 pages/ 目录条目')

  const unixDirZip = buildZip([
    { name: 'manifest.json', data: manifestText },
    { name: 'pages/', data: '', externalAttrs: ((0o040755 << 16) >>> 0) },
    { name: 'pages/main.json', data: pageText },
  ])
  assert.deepEqual(readDshui(unixDirZip), parts, '应允许 Unix 目录模式标记的空 pages/')

  const bomManifest = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(JSON.stringify({ ok: true }), 'utf8'),
  ])
  const bomZip = buildZip([
    { name: 'manifest.json', data: bomManifest },
    { name: 'pages/main.json', data: '{}' },
  ])
  assert.deepEqual(readDshui(bomZip).manifest, { ok: true }, '可容忍 JSON 文本的 UTF-8 BOM')
})

test('上限边界：JSON 恰好 256 KiB 可打包，超 1 字节即拒绝；解压上限有界', async () => {
  const { readDshui, packDshui } = await archiveReady
  const exactManifest = { a: 'x'.repeat(MAX_JSON_SIZE - 8) }
  assert.equal(Buffer.byteLength(JSON.stringify(exactManifest), 'utf8'), MAX_JSON_SIZE)
  const packed = packDshui({ manifest: exactManifest, page: {} })
  assert.equal(readDshui(packed).manifest.a.length, MAX_JSON_SIZE - 8)

  const overManifest = { a: 'x'.repeat(MAX_JSON_SIZE - 7) }
  assert.equal(Buffer.byteLength(JSON.stringify(overManifest), 'utf8'), MAX_JSON_SIZE + 1)
  expectArchiveError(
    () => packDshui({ manifest: overManifest, page: {} }),
    /manifest\.json.*256 KiB/,
    'json-too-large',
  )
  expectArchiveError(
    () => packDshui({ manifest: {}, page: overManifest }),
    /pages\/main\.json.*256 KiB/,
    'json-too-large',
  )

  const bigManifestText = JSON.stringify({ a: 'x'.repeat(MAX_JSON_SIZE) })
  const bigStoreZip = buildZip([
    { name: 'manifest.json', data: bigManifestText },
    { name: 'pages/main.json', data: '{}' },
  ])
  expectArchiveError(() => readDshui(bigStoreZip), /256 KiB/, 'json-too-large')

  // 声明解压大小很小，但 deflate 实际展开超过 256 KiB：必须被限量解压拦截。
  const bombData = JSON.stringify({ a: 'x'.repeat(MAX_JSON_SIZE + 1000) })
  const bombZip = buildZip([
    { name: 'manifest.json', data: bombData, method: 8, uncompressedSize: 1000 },
    { name: 'pages/main.json', data: '{}' },
  ])
  expectArchiveError(() => readDshui(bombZip), /256 KiB/, 'json-too-large')
})

// ===========================================================================
// 二、负向：输入、结构、条目限制、路径与编码
// ===========================================================================

test('readDshui/packDshui 拒绝非法参数、非 ZIP、超 512 KiB、损坏/多余数据与缺失必需文件', async () => {
  const { readDshui, packDshui } = await archiveReady
  const manifestText = JSON.stringify({ name: 'm' })
  const pageText = JSON.stringify({ body: {} })

  expectArchiveError(() => readDshui('not buffer'), /Buffer/, 'invalid-input')
  expectArchiveError(() => readDshui(null), /Buffer/, 'invalid-input')
  expectArchiveError(() => packDshui(null), /manifest/, 'invalid-input')
  expectArchiveError(() => packDshui({ manifest: {}, page: [] }), /JSON 对象/, 'invalid-input')
  expectArchiveError(() => packDshui({ manifest: 'text', page: {} }), /JSON 对象/, 'invalid-input')
  expectArchiveError(() => packDshui({ manifest: {}, page: null }), /JSON 对象/, 'invalid-input')

  expectArchiveError(() => readDshui(Buffer.alloc(0)), /归档为空/, 'not-zip')
  expectArchiveError(() => readDshui(Buffer.from('plain text')), /ZIP|归档/, 'not-zip')
  expectArchiveError(() => readDshui(Buffer.alloc(MAX_ARCHIVE_SIZE + 1, 0x41)), /512 KiB/, 'archive-too-large')

  const valid = buildZip(zipEntries(manifestText, pageText))
  expectArchiveError(() => readDshui(valid.subarray(0, valid.length - 1)), /ZIP|归档|损坏/, 'not-zip')
  expectArchiveError(() => readDshui(Buffer.concat([valid, Buffer.from('tail')])), /ZIP|归档|损坏/, 'not-zip')
  const badEocd = Buffer.from(valid)
  badEocd.writeUInt32LE(0x06054b50, badEocd.length - 22)
  badEocd.writeUInt32LE(0xdeadbeef, badEocd.length - 22)
  expectArchiveError(() => readDshui(badEocd), /ZIP|归档|损坏/, 'not-zip')

  const onlyManifest = buildZip([{ name: 'manifest.json', data: manifestText }])
  expectArchiveError(() => readDshui(onlyManifest), /manifest\.json.*pages\/main\.json|缺少/, 'missing-files')
  const onlyPage = buildZip([{ name: 'pages/main.json', data: pageText }])
  expectArchiveError(() => readDshui(onlyPage), /manifest\.json|缺少/, 'missing-files')
  expectArchiveError(() => readDshui(buildZip([])), /缺少/, 'missing-files')

  expectArchiveError(
    () => readDshui(buildZip([...zipEntries(manifestText, pageText), { name: 'evil.js', data: 'x' }])),
    /不允许的条目|只允许/,
    'unsupported-entry',
  )
  expectArchiveError(
    () => readDshui(buildZip([...zipEntries(manifestText, pageText), { name: 'pages/extra.json', data: '{}' }])),
    /不允许的条目|只允许/,
    'unsupported-entry',
  )
  expectArchiveError(
    () => readDshui(buildZip([...zipEntries(manifestText, pageText), { name: 'assets/', data: '', externalAttrs: 0x10 }])),
    /不允许的条目|只允许/,
    'unsupported-entry',
  )
  expectArchiveError(
    () => readDshui(buildZip([...zipEntries(manifestText, pageText), { name: 'pages', data: '', externalAttrs: 0x10 }])),
    /不允许的条目|只允许/,
    'unsupported-entry',
  )

  const fourEntries = buildZip([
    { name: 'manifest.json', data: manifestText },
    { name: 'pages/', data: '', externalAttrs: 0x10 },
    { name: 'pages/main.json', data: pageText },
    { name: 'extra.txt', data: 'x' },
  ])
  expectArchiveError(() => readDshui(fourEntries), /不允许的条目/, 'unsupported-entry')
  expectArchiveError(() => readDshui(buildZip(Array.from({length:11},(_,i)=>({name:'pages/p'+i+'.json',data:'{}'})))), /条目过多/, 'entry-limit')

  expectArchiveError(
    () => readDshui(buildZip([
      { name: 'manifest.json', data: manifestText },
      { name: 'manifest.json', data: manifestText },
      { name: 'pages/main.json', data: pageText },
    ])),
    /重复条目/,
    'duplicate-entry',
  )
  expectArchiveError(
    () => readDshui(buildZip([
      { name: 'manifest.json', data: manifestText },
      { name: 'pages/', data: '', externalAttrs: 0x10 },
      { name: 'pages/', data: '', externalAttrs: 0x10 },
    ])),
    /重复条目/,
    'duplicate-entry',
  )

  for (const badName of [
    '../manifest.json',
    '/manifest.json',
    'pages/../main.json',
    'pages\\main.json',
    'C:/manifest.json',
    './manifest.json',
    'manifest.json\0',
  ]) {
    expectArchiveError(
      () => readDshui(buildZip([
        { name: badName, data: manifestText },
        { name: 'pages/main.json', data: pageText },
      ])),
      /路径|非法|穿越/,
      'path-traversal',
    )
  }

  const invalidNameZip = buildZip([
    { nameBytes: Buffer.from([0xff, 0xfe]), data: manifestText },
    { name: 'pages/main.json', data: pageText },
  ])
  expectArchiveError(() => readDshui(invalidNameZip), /UTF-8/, 'invalid-utf8')
})

// ===========================================================================
// 三、负向：加密、描述符、压缩方式、ZIP64、多卷与扩展字段
// ===========================================================================

test('readDshui 拒绝加密、数据描述符、未知压缩/标志/版本、ZIP64 与多卷归档', async () => {
  const { readDshui } = await archiveReady
  const manifestText = JSON.stringify({ name: 'm' })
  const pageText = JSON.stringify({ body: {} })
  const zip = (patchOrEntries, options = {}) => {
    const entries = typeof patchOrEntries === 'function'
      ? patchOrEntries(zipEntries(manifestText, pageText))
      : patchOrEntries
    return buildZip(entries, options)
  }
  const zip64Extra = Buffer.from([0x01, 0x00, 0x00, 0x00])

  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].flags = 0x0801
    entries[0].localFlags = 0x0801
    return entries
  })), /加密/, 'encrypted-entry')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].flags = 0x0840
    entries[0].localFlags = 0x0840
    return entries
  })), /加密/, 'encrypted-entry')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].centralExtra = Buffer.from([0x01, 0x99, 0x02, 0x00, 0x00, 0x00])
    return entries
  })), /加密/, 'encrypted-entry')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].flags = 0x0808
    entries[0].localFlags = 0x0808
    return entries
  })), /数据描述符/, 'data-descriptor')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].flags = 0x0820
    entries[0].localFlags = 0x0820
    return entries
  })), /不支持的 ZIP 标志/, 'unsupported-flags')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].method = 12
    entries[0].localMethod = 12
    return entries
  })), /不支持的压缩方式/, 'unsupported-method')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].versionNeeded = 45
    entries[0].localVersionNeeded = 45
    return entries
  })), /ZIP64/, 'zip64')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].versionNeeded = 21
    entries[0].localVersionNeeded = 21
    return entries
  })), /不支持的 ZIP 版本/, 'unsupported-version')

  expectArchiveError(() => readDshui(zip(entries => entries, { totalEntries: 0xffff })), /ZIP64/, 'zip64')
  expectArchiveError(() => readDshui(zip(entries => entries, { diskNumber: 0xffff })), /ZIP64/, 'zip64')
  expectArchiveError(() => readDshui(zip(entries => entries, { cdOffset: 0xffffffff })), /ZIP64/, 'zip64')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].compressedSize = 0xffffffff
    entries[0].localCompressedSize = 0xffffffff
    return entries
  })), /ZIP64/, 'zip64')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].localOffset = 0xffffffff
    return entries
  })), /ZIP64/, 'zip64')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].centralExtra = zip64Extra
    return entries
  })), /ZIP64/, 'zip64')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].localExtra = zip64Extra
    return entries
  })), /ZIP64/, 'zip64')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].centralExtra = Buffer.from([0x01, 0x02])
    return entries
  })), /扩展字段损坏/, 'invalid-extra')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].localExtra = Buffer.from([0x01, 0x02])
    return entries
  })), /扩展字段损坏/, 'invalid-extra')

  expectArchiveError(() => readDshui(zip(entries => entries, { diskNumber: 1 })), /多卷/, 'multi-volume')
  expectArchiveError(() => readDshui(zip(entries => entries, { cdDisk: 1 })), /多卷/, 'multi-volume')
  expectArchiveError(
    () => readDshui(zip(entries => entries, { totalEntries: 2, entriesOnDisk: 1 })),
    /多卷/,
    'multi-volume',
  )
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].diskStart = 1
    return entries
  })), /多卷/, 'multi-volume')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].diskStart = 0xffff
    return entries
  })), /ZIP64/, 'zip64')
})

// ===========================================================================
// 四、负向：链接、目录条目、本地头/中央目录一致性与 CRC/解压
// ===========================================================================

test('readDshui 拒绝符号链接/特殊文件、非法目录条目、本地头不一致、重叠、CRC 与损坏压缩数据', async () => {
  const { readDshui } = await archiveReady
  const manifestText = JSON.stringify({ name: 'm' })
  const pageText = JSON.stringify({ body: {} })
  const zip = (patchOrEntries, options = {}) => {
    const entries = typeof patchOrEntries === 'function'
      ? patchOrEntries(zipEntries(manifestText, pageText))
      : patchOrEntries
    return buildZip(entries, options)
  }

  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].externalAttrs = ((0o120777 << 16) >>> 0)
    return entries
  })), /符号链接|链接/, 'link-not-allowed')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[1].externalAttrs = 0x400
    return entries
  })), /链接|重解析点/, 'link-not-allowed')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].externalAttrs = 0x10
    return entries
  })), /目录|链接/, 'link-not-allowed')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].externalAttrs = ((0o010644 << 16) >>> 0)
    return entries
  })), /特殊文件|链接/, 'link-not-allowed')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[1].externalAttrs = ((0o120777 << 16) >>> 0)
    return entries
  })), /符号链接|链接/, 'link-not-allowed')

  expectArchiveError(() => readDshui(zip([
    { name: 'manifest.json', data: manifestText },
    { name: 'pages/', data: 'x', externalAttrs: 0x10 },
    { name: 'pages/main.json', data: pageText },
  ])), /目录条目.*为空/, 'invalid-directory-entry')
  expectArchiveError(() => readDshui(zip([
    { name: 'manifest.json', data: manifestText },
    { name: 'pages/', data: '', method: 8, externalAttrs: 0x10 },
    { name: 'pages/main.json', data: pageText },
  ])), /目录条目.*为空|store/, 'invalid-directory-entry')

  const mismatches = [
    entries => { entries[0].localFlags = 0x0000; return entries },
    entries => { entries[0].method = 8; entries[0].localMethod = 0; return entries },
    entries => { entries[0].localCrc = (crc32(Buffer.from(manifestText)) ^ 1) >>> 0; return entries },
    entries => { entries[0].localCompressedSize = Buffer.byteLength(manifestText) + 1; return entries },
    entries => { entries[0].localUncompressedSize = Buffer.byteLength(manifestText) + 1; return entries },
    entries => { entries[0].localNameBytes = Buffer.from('MAnifest.json', 'utf8'); return entries },
  ]
  for (const patch of mismatches) {
    expectArchiveError(() => readDshui(zip(patch)), /本地文件头.*不一致/, 'local-central-mismatch')
  }
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].localVersionNeeded = 45
    return entries
  })), /ZIP64/, 'zip64')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].localExtra = Buffer.from([0x01, 0x00, 0x00, 0x00])
    return entries
  })), /ZIP64/, 'zip64')

  expectArchiveError(() => readDshui(zip(entries => {
    entries[1].localOffset = 0
    return entries
  })), /重叠/, 'overlap')
  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].localOffset = 1
    entries[1].localOffset = 1 + Buffer.byteLength(manifestText) + 30 + 'manifest.json'.length
    return entries
  })), /间隙|不连续|未声明/, 'layout-gap')

  const badLocalSignature = Buffer.from(zip(entries => entries))
  badLocalSignature.writeUInt32LE(0xdeadbeef, 0)
  expectArchiveError(() => readDshui(badLocalSignature), /本地文件头签名无效/, 'corrupt-local-header')
  const badLocalVersion = Buffer.from(zip(entries => entries))
  badLocalVersion.writeUInt16LE(10, 4)
  expectArchiveError(() => readDshui(badLocalVersion), /本地文件头.*不一致/, 'local-central-mismatch')
  const badLocalTime = Buffer.from(zip(entries => entries))
  badLocalTime.writeUInt16LE(1, 10)
  expectArchiveError(() => readDshui(badLocalTime), /本地文件头.*不一致/, 'local-central-mismatch')

  expectArchiveError(() => readDshui(zip(entries => {
    const wrongCrc = (crc32(Buffer.from(manifestText)) ^ 1) >>> 0
    entries[0].crc = wrongCrc
    entries[0].localCrc = wrongCrc
    return entries
  })), /CRC32/, 'crc-mismatch')

  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].uncompressedSize = Buffer.byteLength(manifestText) + 1
    entries[0].localUncompressedSize = Buffer.byteLength(manifestText) + 1
    return entries
  })), /大小与声明不一致/, 'size-mismatch')

  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].method = 8
    entries[0].localMethod = 8
    entries[0].uncompressedSize = 1
    entries[0].localUncompressedSize = 1
    return entries
  })), /大小与声明不一致/, 'size-mismatch')

  expectArchiveError(() => readDshui(zip(entries => {
    entries[0].method = 8
    entries[0].localMethod = 8
    entries[0].compressedData = Buffer.from([0xff, 0xff, 0xff])
    entries[0].uncompressedSize = 2
    entries[0].localUncompressedSize = 2
    return entries
  })), /解压.*失败/, 'decompress-failed')

  expectArchiveError(() => readDshui(zip(entries => {
    const data = Buffer.from(manifestText)
    const deflated = zlib.deflateRawSync(data)
    entries[0].method = 8
    entries[0].localMethod = 8
    entries[0].compressedData = Buffer.concat([deflated, Buffer.from('junk')])
    return entries
  })), /多余字节|长度不一致/, 'corrupt-deflate')
})

// ===========================================================================
// 五、JSON 内容、危险键与打包序列化
// ===========================================================================

test('readDshui/packDshui 校验 JSON、UTF-8、顶层对象与危险键，拒绝循环引用', async () => {
  const { readDshui, packDshui } = await archiveReady
  const makeZip = (manifest, page = '{}') => buildZip([
    { name: 'manifest.json', data: manifest },
    { name: 'pages/main.json', data: page },
  ])

  expectArchiveError(() => readDshui(makeZip('{')), /不是有效的 JSON/, 'invalid-json')
  expectArchiveError(() => readDshui(makeZip('{}', '{')), /pages\/main\.json.*JSON/, 'invalid-json')
  expectArchiveError(() => readDshui(makeZip(Buffer.from([0xff, 0xfe]))), /UTF-8/, 'invalid-utf8')
  expectArchiveError(() => readDshui(makeZip('{}', Buffer.from([0x7b, 0xff, 0x7d]))), /UTF-8/, 'invalid-utf8')
  expectArchiveError(() => readDshui(makeZip('[]')), /顶层必须是 JSON 对象/, 'invalid-json-root')
  expectArchiveError(() => readDshui(makeZip('null')), /顶层必须是 JSON 对象/, 'invalid-json-root')
  expectArchiveError(() => readDshui(makeZip('123')), /顶层必须是 JSON 对象/, 'invalid-json-root')
  expectArchiveError(() => readDshui(makeZip('"text"')), /顶层必须是 JSON 对象/, 'invalid-json-root')
  expectArchiveError(() => readDshui(makeZip('{}', '[]')), /顶层必须是 JSON 对象/, 'invalid-json-root')

  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const raw = `{"outer":{"${key}":{"polluted":true}}}`
    expectArchiveError(() => readDshui(makeZip(raw)), /不允许的键/, 'dangerous-key')
    assert.equal({}.polluted, undefined)
  }
  expectArchiveError(
    () => readDshui(makeZip('{"__proto__":{"polluted":true}}')),
    /不允许的键/,
    'dangerous-key',
  )
  assert.equal({}.polluted, undefined)

  const badManifest = JSON.parse('{"outer":{"__proto__":{"polluted":true}}}')
  expectArchiveError(
    () => packDshui({ manifest: badManifest, page: {} }),
    /不允许的键/,
    'dangerous-key',
  )
  const badPage = JSON.parse('{"constructor":{"prototype":{"polluted":true}}}')
  expectArchiveError(
    () => packDshui({ manifest: {}, page: badPage }),
    /不允许的键/,
    'dangerous-key',
  )
  assert.equal({}.polluted, undefined)

  const circular = { name: 'loop' }
  circular.self = circular
  expectArchiveError(
    () => packDshui({ manifest: circular, page: {} }),
    /循环引用|无法转换/,
    'serialize-failed',
  )
  expectArchiveError(
    () => packDshui({ manifest: { big: 1n }, page: {} }),
    /无法转换|循环引用/,
    'serialize-failed',
  )
  expectArchiveError(
    () => packDshui({ manifest: { toJSON() { return [1, 2] } }, page: {} }),
    /JSON 对象/,
    'invalid-input',
  )
})

// ===========================================================================
// 六、CLI：pack / inspect、不覆盖、目录检查与错误提示
// ===========================================================================

test('CLI：pack 成功后 inspect 只输出摘要且不泄露内容；已存在输出拒绝覆盖', async t => {
  const { readDshui } = await archiveReady
  const root = makeTemp(t)
  const parts = importablePage()
  parts.manifest.name = 'SECRET_MANIFEST_VALUE_123'
  parts.page.meta.title = 'SECRET_PAGE_VALUE_456'
  const dir = makeBundleAt(root, 'bundle', parts)
  const out = path.join(root, 'demo.dshui')

  let run = await runCli(['pack', dir, out])
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stderr, '')
  assert.match(run.stdout, /已生成/)
  assert.match(run.stdout, /manifest\.json/)
  assert.ok(fs.existsSync(out))
  const before = fs.readFileSync(out)
  assert.deepEqual(readDshui(before), parts)

  run = await runCli(['pack', dir, out])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /已存在|拒绝覆盖/)
  assert.deepEqual(fs.readFileSync(out), before, '拒绝覆盖时不得改写原文件')

  run = await runCli(['inspect', out])
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stderr, '')
  assert.match(run.stdout, /归档有效/)
  assert.match(run.stdout, /归档大小/)
  assert.match(run.stdout, /manifest\.json/)
  assert.match(run.stdout, /pages\/main\.json/)
  assert.equal(run.stdout.includes('SECRET_MANIFEST_VALUE_123'), false, 'inspect 不应输出清单内容')
  assert.equal(run.stdout.includes('SECRET_PAGE_VALUE_456'), false, 'inspect 不应输出页面内容')
})

test('CLI pack：检查目录只含两个文件、拒绝多余项与缺失项，不产生输出', async t => {
  const root = makeTemp(t)

  let dir = makeBundleAt(root, 'with-file')
  fs.writeFileSync(path.join(dir, 'evil.js'), 'process.exit(1)', 'utf8')
  let out = path.join(root, 'with-file.dshui')
  let run = await runCli(['pack', dir, out])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /只能包含|多余项/)
  assert.equal(fs.existsSync(out), false)

  dir = makeBundleAt(root, 'with-dir')
  fs.mkdirSync(path.join(dir, 'assets'))
  out = path.join(root, 'with-dir.dshui')
  run = await runCli(['pack', dir, out])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /只能包含|多余项/)
  assert.equal(fs.existsSync(out), false)

  dir = makeBundleAt(root, 'pages-extra')
  fs.writeFileSync(path.join(dir, 'pages', 'other.json'), '{}', 'utf8')
  out = path.join(root, 'pages-extra.dshui')
  run = await runCli(['pack', dir, out])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /pages\/ 目录只能包含 main\.json/)
  assert.equal(fs.existsSync(out), false)

  dir = path.join(root, 'missing-manifest')
  writeJson(path.join(dir, 'pages', 'main.json'), {})
  run = await runCli(['pack', dir, path.join(root, 'missing-manifest.dshui')])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /缺少必需文件：manifest\.json/)

  dir = path.join(root, 'missing-pages')
  writeJson(path.join(dir, 'manifest.json'), {})
  run = await runCli(['pack', dir, path.join(root, 'missing-pages.dshui')])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /缺少必需文件：pages\/main\.json/)

  dir = path.join(root, 'missing-page-file')
  writeJson(path.join(dir, 'manifest.json'), {})
  fs.mkdirSync(path.join(dir, 'pages'), { recursive: true })
  run = await runCli(['pack', dir, path.join(root, 'missing-page-file.dshui')])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /缺少必需文件：pages\/main\.json/)

  dir = makeBundleAt(root, 'manifest-is-dir')
  fs.rmSync(path.join(dir, 'manifest.json'))
  fs.mkdirSync(path.join(dir, 'manifest.json'))
  run = await runCli(['pack', dir, path.join(root, 'manifest-is-dir.dshui')])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /不是普通文件：manifest\.json/)

  dir = makeBundleAt(root, 'bad-json')
  fs.writeFileSync(path.join(dir, 'manifest.json'), '{', 'utf8')
  run = await runCli(['pack', dir, path.join(root, 'bad-json.dshui')])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /manifest\.json 不是有效的 JSON/)

  dir = makeBundleAt(root, 'bad-utf8')
  fs.writeFileSync(path.join(dir, 'manifest.json'), Buffer.from([0xff, 0xfe]))
  run = await runCli(['pack', dir, path.join(root, 'bad-utf8.dshui')])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /UTF-8/)

  dir = makeBundleAt(root, 'too-large')
  fs.writeFileSync(path.join(dir, 'manifest.json'), 'x'.repeat(MAX_JSON_SIZE + 1), 'utf8')
  run = await runCli(['pack', dir, path.join(root, 'too-large.dshui')])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /256 KiB/)

  dir = makeBundleAt(root, 'dangerous-key')
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    '{"outer":{"__proto__":{"polluted":true}}}',
    'utf8',
  )
  out = path.join(root, 'dangerous-key.dshui')
  run = await runCli(['pack', dir, out])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /不允许的键/)
  assert.equal(fs.existsSync(out), false)
  assert.equal({}.polluted, undefined)

  run = await runCli(['pack', path.join(root, 'does-not-exist'), path.join(root, 'x.dshui')])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /路径不存在/)

  dir = makeBundleAt(root, 'missing-parent', importablePage())
  run = await runCli(['pack', dir, path.join(root, 'no-such-subdir', 'out.dshui')])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /无法写入|路径不存在/)
})

function importablePage() {
  return {
    manifest: {name:'Example', extensionId:'dshui:test', version:'1', protocols:[1], entries:['plugins']},
    page: {meta:{id:'main',title:'Example',entry:'plugins'}, state:{remote:{}}, body:{type:'Text',text:'Hello'}}
  }
}

test('多页面严格匹配清单，逐页验证动作、主机数据和路由目标',async()=>{
  const {pageOrder,packDshui,readDshui} = await archiveReady
  const {validateDshuiDefinition} = await import('../packages/plugin/remote-ui-protocol.mjs')
  for (const pages of [null,[],['second'],['main','main'],['main','../x'],['main','con'],['main','constructor'],
    ['main','a','b','c','d','e','f','g','h']]) assert.throws(()=>pageOrder({pages}))
  const bundle = importablePage()
  bundle.manifest.pages = ['main','note']
  bundle.manifest.dataSource = 'system'
  assert.throws(()=>packDshui(bundle))
  const note = {...importablePage().page,meta:{id:'note',title:'Notes'}}
  bundle.pages = {note}
  assert.deepEqual(readDshui(packDshui(bundle)),bundle)
  assert.ok(validateDshuiDefinition(bundle).fields.required.includes('package.pages'))
  for (const bad of [{meta:{id:'wrong',title:'x'}},{meta:{...note.meta,dshui:{}}},
    {state:{remote:{cpu:1}}},{body:{type:'WebView'}},
    {actions:{go:{type:'set',target:'local.page',value:'missing'}}},
    {actions:{go:{type:'set',target:'local.page',value:{bind:'remote.cpu'}}}},
    {actions:{write:{type:'call',method:'hidden'}}}]) {
    assert.throws(()=>validateDshuiDefinition({...bundle,pages:{note:{...note,...bad}}}))
  }
  assert.throws(()=>readDshui(buildZip(zipEntries(JSON.stringify(bundle.manifest),JSON.stringify(bundle.page)))),/缺少/)
})

test('组合包离线制作、检查、拆包、再组合保持原始页面字节和配套皮肤',async t=>{
  const {readDistribution} = await archiveReady
  const root = makeTemp(t)
  const file = name=>path.join(root,name)
  const skin = path.resolve(__dirname,'../packages/plugin/skills/dsh-remote-skin/assets/harbor.dshskin.json')
  const cli=async(...args)=>{const r=await runCli(args);assert.equal(r.status,0,r.stderr);return r.stdout}
  await cli('init','studio',file('ui'))
  await cli('pack',file('ui'),file('page.dshui'))
  await cli('combine',file('page.dshui'),skin,file('pack.dshpack'))
  assert.notEqual((await runCli(['combine',file('ui'),skin,file('pack.dshpack')])).status,0)
  assert.match(await cli('inspect',file('pack.dshpack')),/页面数量 · 3/)
  await cli('preview',file('pack.dshpack'),file('demo.html'))
  assert.match(fs.readFileSync(file('demo.html'),'utf8'),/--dsr-bg:#EFF7FF/)
  await cli('unpack',file('pack.dshpack'),file('copy'))
  assert.deepEqual(fs.readFileSync(file('page.dshui')),fs.readFileSync(file('copy/page.dshui')))
  assert.deepEqual(JSON.parse(fs.readFileSync(file('copy/skin.dshskin.json'))),JSON.parse(fs.readFileSync(skin)))
  await cli('combine',file('copy/ui'),file('copy/skin.dshskin.json'),file('round.dshpack'))
  const bytes = fs.readFileSync(file('pack.dshpack'))
  assert.deepEqual(bytes,fs.readFileSync(file('round.dshpack')))
  const doc = JSON.parse(bytes)
  for(const patch of [{version:2},{archive:doc.archive+'='},{archive:bytes.toString('base64')},{other:1},
    {skin:{...doc.skin,script:'unsafe'}},{skin:null}])
    assert.throws(()=>readDistribution(Buffer.from(JSON.stringify({...doc,...patch}))))
})

test('页面包制作工具从模板到检查、离线预览、拆包，保留源稿且拒绝覆盖', async t => {
  const root = makeTemp(t)
  const cli = async (...args) => {
    const res = await runCli(args)
    assert.equal(res.status,0,res.stderr)
    return res.stdout
  }
  for (const name of ['system','trends','feed']) {
    const dir = path.join(root,name), output = dir+'.dshui', preview = dir+'.html'
    await cli('init',name,dir)
    assert.notEqual((await runCli(['init',name,dir])).status,0)
    await cli('check',dir)
    await cli('pack',dir,output)
    const summary = await cli('inspect',output)
    const hash = require('node:crypto').createHash('sha256').update(fs.readFileSync(output)).digest('hex')
    assert.ok(summary.includes(hash))
    await cli('preview',output,preview)
    assert.match(fs.readFileSync(preview,'utf8'),/离线预览 · 未连接主机/)
    assert.notEqual((await runCli(['preview',output,preview])).status,0)
    await cli('unpack',output,dir+'-copy')
    for (const file of ['manifest.json','pages/main.json']) {
      const read = base => JSON.parse(fs.readFileSync(path.join(base,file),'utf8'))
      assert.deepEqual(read(dir),read(dir+'-copy'))
    }
  }
  assert.notEqual((await runCli(['init','../other',path.join(root,'other')])).status,0)
})

test('手机、基础中转与插件提供同一套离线制作工具，复制给 AI 的最小示例可导入', async () => {
  const {validateDshuiDefinition} = await import('../packages/plugin/remote-ui-protocol.mjs')
  const {isWebAsset} = require('../relay/basic-http.cjs')
  const read = name => fs.readFileSync(path.join(__dirname,'..',name),'utf8').replaceAll('\r\n','\n')
  const bundle = read('public/page-skill.json')
  assert.equal(bundle, read('packages/plugin/public/page-skill.json'))
  assert.ok(Buffer.byteLength(bundle) <= 192 * 1024)
  for (const prefix of ['/','/remote/']) {
    assert.ok(isWebAsset({method:'GET',url:prefix+'page-skill.json?dsr-build=test'}))
    assert.equal(isWebAsset({method:'GET',url:prefix+'other-skill.json'}),false)
  }
  const {zip,prompt} = JSON.parse(bundle)
  const samples = Array.from(prompt.matchAll(/```json\n([^]+?)\n```/g),([,body])=>JSON.parse(body))
  assert.equal(samples.length,2)
  validateDshuiDefinition({manifest:samples[0],page:samples[1]})
  const refs = 'packages/plugin/skills/dsh-remote-extension-dev/references/'
  const skill = read(refs+'page-package.md')
  assert.equal(prompt,skill.replace(/^---\n[\s\S]*?\n---\n/,'').trim())
  const files = [
    ['SKILL.md',skill],['references/protocol-v1.md',read(refs+'protocol-v1.md')],
    ['scripts/dshui.mjs'],['packages/plugin/dshui-archive.mjs'],['packages/plugin/remote-ui-protocol.mjs'],
    ['packages/plugin/remote-extension-dev.mjs'],['public/remote-extensions.js'],['public/remote-extensions.css'],
    ['public/package.json','{"type":"commonjs"}\n'],
    ...['scripts/pack.cjs','scripts/skin.cjs','assets/harbor.dshskin.json','assets/motifs.json','assets/tide.dshskin.json']
      .map(file=>['packages/plugin/skills/dsh-remote-skin/'+file]),
    ...['system','trends','feed','studio'].flatMap(id=>[['examples/dshui/'+id+'/manifest.json'],['examples/dshui/'+id+'/pages/main.json']]),
    ['examples/dshui/studio/pages/details.json'],['examples/dshui/studio/pages/notes.json']
  ]
  const archive = Buffer.from(zip,'base64')
  let offset = 0
  for (const [name,text] of files) {
    assert.equal(archive.readUInt32LE(offset),0x04034b50)
    const method = archive.readUInt16LE(offset+8)
    const end = offset+30+archive.readUInt16LE(offset+26)
    assert.equal(archive.toString('utf8',offset+30,end),'dsh-remote-page/'+name)
    const start = end+archive.readUInt16LE(offset+28)
    offset = start+archive.readUInt32LE(offset+18)
    const data = archive.subarray(start,offset)
    assert.ok([0,8].includes(method))
    assert.equal((method ? zlib.inflateRawSync(data) : data).toString(),text ?? read(name))
  }
  assert.equal(archive.readUInt32LE(offset),0x02014b50)
  assert.equal(archive.readUInt16LE(archive.length-12),files.length)
})

test('通过 ZIP 结构检查的非法页面也在打包和导入前被拒绝', async t => {
  const {packDshui} = await archiveReady
  const dir = makeTemp(t)
  for (const [field,alter] of [
    ['extensionId',b=>b.manifest.extensionId='other:panel'],
    ['dataSource',b=>b.manifest.dataSource='network'],
    ['remote.cpu',b=>{b.manifest.dataSource='system';b.page.state.remote.cpu=20}],
    ['remote.connected',b=>{b.manifest.dataSource='feed';b.page.state.remote.connected=false}]
  ]) {
    const b=importablePage()
    alter(b)
    const source=makeBundleAt(dir,field,b)
    const file=source+'.dshui'
    const packed=await runCli(['pack',source,file])
    assert.equal(packed.status,1)
    assert.ok(packed.stderr.includes(field),packed.stderr)
    assert.equal(fs.existsSync(file),false)
    fs.writeFileSync(file,packDshui(b))
    assert.equal((await runCli(['inspect',file])).status,1)
  }
})

test('CLI pack：拒绝目录中的符号链接（环境无法创建时跳过）', async t => {
  const root = makeTemp(t)
  const dir = path.join(root, 'bundle')
  writeJson(path.join(dir, 'pages', 'main.json'), {})
  const target = path.join(root, 'real-manifest.json')
  writeJson(target, { name: 'real' })
  try {
    fs.symlinkSync(target, path.join(dir, 'manifest.json'), 'file')
  } catch (error) {
    if (error && ['EPERM', 'EACCES', 'ENOSYS', 'EINVAL', 'UNKNOWN'].includes(error.code)) {
      t.skip(`当前环境无法创建符号链接：${error.code}`)
      return
    }
    throw error
  }
  const out = path.join(root, 'out.dshui')
  const run = await runCli(['pack', dir, out])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /不允许符号链接|符号链接/)
  assert.equal(fs.existsSync(out), false)
})

test('CLI inspect 与用法：坏归档/不存在/目录报错；帮助、缺参数、未知命令返回用法码', async t => {
  const root = makeTemp(t)
  const bundle = makeBundleAt(root, 'bundle')

  let run = await runCli(['--help'])
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stderr, '')
  assert.match(run.stdout, /pack/)
  assert.match(run.stdout, /inspect/)
  assert.match(run.stdout, /退出码/)

  run = await runCli([])
  assert.equal(run.status, 2)
  assert.match(run.stderr, /缺少命令/)

  run = await runCli(['bogus'])
  assert.equal(run.status, 2)
  assert.match(run.stderr, /未知命令：bogus/)

  run = await runCli(['pack'])
  assert.equal(run.status, 2)
  assert.match(run.stderr, /pack 需要且只需要两个参数/)

  run = await runCli(['pack', bundle])
  assert.equal(run.status, 2)
  assert.match(run.stderr, /pack 需要且只需要两个参数/)

  run = await runCli(['inspect'])
  assert.equal(run.status, 2)
  assert.match(run.stderr, /inspect 需要且只需要一个参数/)

  run = await runCli(['pack', '--bogus', bundle])
  assert.equal(run.status, 2)
  assert.match(run.stderr, /未知选项：--bogus/)

  run = await runCli(['inspect', '--help'])
  assert.equal(run.status, 0)
  assert.match(run.stdout, /用法/)

  run = await runCli(['inspect', path.join(root, 'missing.dshui')])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /路径不存在/)

  run = await runCli(['inspect', bundle])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /不是普通文件/)

  const badArchive = path.join(root, 'bad.dshui')
  fs.writeFileSync(badArchive, 'not a zip', 'utf8')
  run = await runCli(['inspect', badArchive])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /ZIP|归档/)

  const tooLarge = path.join(root, 'large.dshui')
  fs.writeFileSync(tooLarge, Buffer.alloc(MAX_ARCHIVE_SIZE + 1, 0x41))
  run = await runCli(['inspect', tooLarge])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /512 KiB/)
})
