/**
 * DSH Remote 自定义页面包（.dshui）归档工具。
 *
 * .dshui 只包含清单和已声明的页面。组合包将原始归档和配套皮肤一起交付。
 */
import { TextDecoder } from 'node:util'
import zlib from 'node:zlib'
import skinPack from './skills/dsh-remote-skin/scripts/pack.cjs'

const MAX_ARCHIVE_SIZE = 512 * 1024
const MAX_JSON_SIZE = 256 * 1024
const MAX_ENTRIES = 10 // manifest, optional directory, up to eight pages
export const MAX_SUITE_SIZE = 3 * 1024 * 1024
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const DOS_TIME = 0
const DOS_DATE = 0x0021 // 1980-01-01

/** 归档工具的可捕获错误，message 为中文友好提示，code 为稳定的错误分类。 */
export class DshuiArchiveError extends Error {
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'DshuiArchiveError'
    this.code = code
    if (options.cause !== undefined) this.cause = options.cause
  }
}

function fail(code, message) {
  throw new DshuiArchiveError(code, message)
}

function quoteName(name) {
  return JSON.stringify(String(name))
}

function asBuffer(value, label) {
  if (Buffer.isBuffer(value)) return value
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  fail('invalid-input', `${label}必须是 Buffer 或 Uint8Array。`)
}

let crcTable = null
function getCrcTable() {
  if (crcTable) return crcTable
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  crcTable = table
  return table
}

function crc32(buffer) {
  const table = getCrcTable()
  let crc = 0xffffffff
  for (let index = 0; index < buffer.length; index += 1) {
    crc = table[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function decodeUtf8(bytes, label) {
  try {
    return UTF8_DECODER.decode(bytes)
  } catch {
    fail('invalid-utf8', `${label}不是有效的 UTF-8 文本。`)
  }
}

function ensureRange(buffer, offset, length, label) {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 0 ||
    offset + length > buffer.length
  ) {
    fail('corrupt-archive', `${label}超出归档范围，文件可能已损坏。`)
  }
}

function validateExtraFields(extra, label) {
  let offset = 0
  while (offset < extra.length) {
    if (offset + 4 > extra.length) fail('invalid-extra', `${label}的扩展字段损坏。`)
    const id = extra.readUInt16LE(offset)
    const size = extra.readUInt16LE(offset + 2)
    offset += 4
    if (offset + size > extra.length) fail('invalid-extra', `${label}的扩展字段损坏。`)
    if (id === 0x0001) fail('zip64', `${label}使用了不支持的 ZIP64 扩展字段。`)
    if (id === 0x0017 || id === 0x9901) {
      fail('encrypted-entry', `${label}包含加密扩展字段，不支持加密归档。`)
    }
    offset += size
  }
}

function validateFlags(flags, label) {
  if ((flags & 0x0001) !== 0 || (flags & 0x0040) !== 0) {
    fail('encrypted-entry', `${label}包含加密内容，不支持加密归档。`)
  }
  if ((flags & 0x0008) !== 0) {
    fail('data-descriptor', `${label}使用了数据描述符，不支持；请使用普通 ZIP 打包。`)
  }
  const unsupported = flags & ~(0x0006 | 0x0800)
  if (unsupported !== 0) {
    fail('unsupported-flags', `${label}使用了不支持的 ZIP 标志（0x${unsupported.toString(16)}）。`)
  }
}

function validateVersionNeeded(versionNeeded, label) {
  if (versionNeeded >= 45) fail('zip64', `${label}使用了不支持的 ZIP64 或更高版本特性。`)
  if (versionNeeded > 20) fail('unsupported-version', `${label}使用了不支持的 ZIP 版本（${versionNeeded}）。`)
}

function validateEntryType(externalAttrs, isDirectory, name) {
  const label = `条目 ${quoteName(name)}`
  if ((externalAttrs & 0x00000400) !== 0) {
    fail('link-not-allowed', `${label}是链接或重解析点，不允许。`)
  }
  const mode = (externalAttrs >>> 16) & 0xffff
  const fileType = mode & 0o170000
  if (fileType === 0o120000) fail('link-not-allowed', `${label}是符号链接，不允许。`)
  if (isDirectory) {
    if (fileType !== 0 && fileType !== 0o040000) {
      fail('link-not-allowed', `${label}不是普通目录，不允许。`)
    }
    return
  }
  if ((externalAttrs & 0x00000010) !== 0) {
    fail('link-not-allowed', `${label}被标记为目录，不允许用于文件。`)
  }
  if (fileType !== 0 && fileType !== 0o100000) {
    fail('link-not-allowed', `${label}不是普通文件（可能是链接或特殊文件），不允许。`)
  }
}

function classifyEntryName(name) {
  if (name.length === 0) fail('unsupported-entry', '归档包含空文件名条目，已拒绝。')
  if (name.includes('\0')) fail('path-traversal', '归档条目名包含非法字符，已拒绝。')
  if (name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
    fail('path-traversal', `归档条目包含非法路径：${quoteName(name)}。`)
  }
  const segments = name.split('/')
  if (segments.some(segment => segment === '.' || segment === '..')) {
    fail('path-traversal', `归档条目包含路径穿越：${quoteName(name)}。`)
  }
  if (name === 'pages/') return 'directory'
  if (name === 'manifest.json' || /^pages\/[a-z][a-z0-9-]{0,31}\.json$/.test(name)) return 'file'
  fail(
    'unsupported-entry',
    `归档只允许清单和声明的页面，发现不允许的条目：${quoteName(name)}。`,
  )
}

// Validate names before using them as source paths, including on Windows.
export function pageOrder(manifest) {
  const ids = manifest?.pages === undefined ? ['main'] : manifest.pages
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 8 || ids[0] !== 'main' ||
      new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' ||
        !/^[a-z][a-z0-9-]{0,31}$/.test(id) || DANGEROUS_KEYS.has(id) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(id))) {
    fail('invalid-pages','manifest.pages 需要 1–8 个不重复的短标识，以 main 开头。')
  }
  return ids
}

function findEocd(data) {
  if (data.length < 22) fail('not-zip', '文件太小，不是有效的 .dshui 归档。')
  const earliest = Math.max(0, data.length - 22 - 0xffff)
  let found = -1
  let matches = 0
  for (let offset = data.length - 22; offset >= earliest; offset -= 1) {
    if (data.readUInt32LE(offset) !== 0x06054b50) continue
    const commentLength = data.readUInt16LE(offset + 20)
    if (offset + 22 + commentLength !== data.length) continue
    found = offset
    matches += 1
  }
  if (matches === 0) {
    fail('not-zip', '找不到 ZIP 中央目录结束记录，文件不是有效的 .dshui 归档或已损坏。')
  }
  if (matches > 1) fail('ambiguous-eocd', '归档包含多个中央目录结束记录，结构不明确，已拒绝。')
  return found
}

function parseCentralDirectory(data, cdOffset, cdSize, totalEntries) {
  if (totalEntries === 0) fail('missing-files', '归档缺少 manifest.json 与 pages/main.json。')
  if (totalEntries > MAX_ENTRIES) {
    fail('entry-limit', `归档条目过多（${totalEntries} 个），最多只允许 ${MAX_ENTRIES} 个。`)
  }
  const cdEnd = cdOffset + cdSize
  if (cdEnd > data.length) fail('corrupt-central-directory', '中央目录超出归档范围，文件可能已损坏。')

  const entries = []
  const seenNames = new Set()
  let offset = cdOffset
  for (let index = 0; index < totalEntries; index += 1) {
    ensureRange(data, offset, 46, '中央目录条目')
    if (data.readUInt32LE(offset) !== 0x02014b50) {
      fail('corrupt-central-directory', '中央目录记录签名无效，文件可能已损坏。')
    }
    const versionMadeBy = data.readUInt16LE(offset + 4)
    const versionNeeded = data.readUInt16LE(offset + 6)
    const flags = data.readUInt16LE(offset + 8)
    const method = data.readUInt16LE(offset + 10)
    const dosTime = data.readUInt16LE(offset + 12)
    const dosDate = data.readUInt16LE(offset + 14)
    const crc = data.readUInt32LE(offset + 16)
    const compressedSize = data.readUInt32LE(offset + 20)
    const uncompressedSize = data.readUInt32LE(offset + 24)
    const nameLength = data.readUInt16LE(offset + 28)
    const extraLength = data.readUInt16LE(offset + 30)
    const commentLength = data.readUInt16LE(offset + 32)
    const diskStart = data.readUInt16LE(offset + 34)
    const internalAttrs = data.readUInt16LE(offset + 36)
    const externalAttrs = data.readUInt32LE(offset + 38)
    const localOffset = data.readUInt32LE(offset + 42)

    const headerEnd = offset + 46
    const nextOffset = headerEnd + nameLength + extraLength + commentLength
    if (nextOffset > cdEnd) {
      fail('corrupt-central-directory', '中央目录条目长度超出声明范围，文件可能已损坏。')
    }
    ensureRange(data, headerEnd, nameLength + extraLength + commentLength, '中央目录条目')
    const nameBytes = data.subarray(headerEnd, headerEnd + nameLength)
    const extra = data.subarray(headerEnd + nameLength, headerEnd + nameLength + extraLength)
    const name = decodeUtf8(nameBytes, '归档条目名')
    const label = `条目 ${quoteName(name)}`

    validateVersionNeeded(versionNeeded, label)
    if (diskStart === 0xffff) fail('zip64', `${label}使用了不支持的 ZIP64 多卷标记。`)
    if (diskStart !== 0) fail('multi-volume', '不支持多卷 ZIP 归档。')
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localOffset === 0xffffffff
    ) {
      fail('zip64', `${label}使用了不支持的 ZIP64。`)
    }
    validateFlags(flags, label)
    validateExtraFields(extra, `${label}的中央目录`)
    const kind = classifyEntryName(name)
    if (seenNames.has(name)) fail('duplicate-entry', `归档包含重复条目：${quoteName(name)}。`)
    seenNames.add(name)

    validateEntryType(externalAttrs, kind === 'directory', name)
    if (kind === 'directory') {
      if (method !== 0 || compressedSize !== 0 || uncompressedSize !== 0 || crc !== 0) {
        fail('invalid-directory-entry', `目录条目 ${quoteName(name)} 必须为空且使用 store 方式。`)
      }
    } else {
      if (method !== 0 && method !== 8) {
        fail('unsupported-method', `条目 ${quoteName(name)} 使用了不支持的压缩方式（${method}），仅支持 store/deflate。`)
      }
      if (uncompressedSize > MAX_JSON_SIZE) {
        fail('json-too-large', `条目 ${quoteName(name)} 解压后超过 256 KiB 上限。`)
      }
    }

    entries.push({
      name,
      kind,
      nameBytes,
      versionMadeBy,
      versionNeeded,
      flags,
      method,
      dosTime,
      dosDate,
      crc,
      compressedSize,
      uncompressedSize,
      diskStart,
      internalAttrs,
      externalAttrs,
      localOffset,
      dataStart: -1,
      dataEnd: -1,
    })
    offset = nextOffset
  }
  if (offset !== cdEnd) {
    fail('corrupt-central-directory', '中央目录长度与声明不一致，文件可能已损坏。')
  }
  return entries
}

function parseLocalHeader(data, entry, expectedOffset, cdOffset) {
  const label = `条目 ${quoteName(entry.name)}`
  if (entry.localOffset < expectedOffset) {
    fail('overlap', `${label}与前面的条目重叠，已拒绝。`)
  }
  if (entry.localOffset > expectedOffset) {
    fail('layout-gap', `${label}之前存在未声明的间隙或多余数据，已拒绝。`)
  }
  const offset = entry.localOffset
  ensureRange(data, offset, 30, `${label}的本地文件头`)
  if (data.readUInt32LE(offset) !== 0x04034b50) {
    fail('corrupt-local-header', `${label}的本地文件头签名无效，归档可能已损坏。`)
  }
  const versionNeeded = data.readUInt16LE(offset + 4)
  const flags = data.readUInt16LE(offset + 6)
  const method = data.readUInt16LE(offset + 8)
  const dosTime = data.readUInt16LE(offset + 10)
  const dosDate = data.readUInt16LE(offset + 12)
  const crc = data.readUInt32LE(offset + 14)
  const compressedSize = data.readUInt32LE(offset + 18)
  const uncompressedSize = data.readUInt32LE(offset + 22)
  const nameLength = data.readUInt16LE(offset + 26)
  const extraLength = data.readUInt16LE(offset + 28)

  validateVersionNeeded(versionNeeded, `${label}的本地文件头`)
  validateFlags(flags, `${label}的本地文件头`)
  if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
    fail('zip64', `${label}使用了不支持的 ZIP64。`)
  }
  ensureRange(data, offset + 30, nameLength + extraLength, `${label}的本地文件头`)
  const localNameBytes = data.subarray(offset + 30, offset + 30 + nameLength)
  const localExtra = data.subarray(
    offset + 30 + nameLength,
    offset + 30 + nameLength + extraLength,
  )
  validateExtraFields(localExtra, `${label}的本地文件头`)

  if (!localNameBytes.equals(entry.nameBytes)) {
    fail('local-central-mismatch', `${label}的本地文件头文件名与中央目录不一致。`)
  }
  if (versionNeeded !== entry.versionNeeded) {
    fail('local-central-mismatch', `${label}的本地文件头 ZIP 版本与中央目录不一致。`)
  }
  if (flags !== entry.flags) {
    fail('local-central-mismatch', `${label}的本地文件头标志与中央目录不一致。`)
  }
  if (method !== entry.method) {
    fail('local-central-mismatch', `${label}的本地文件头压缩方式与中央目录不一致。`)
  }
  if (dosTime !== entry.dosTime || dosDate !== entry.dosDate) {
    fail('local-central-mismatch', `${label}的本地文件头时间戳与中央目录不一致。`)
  }
  if (crc !== entry.crc) {
    fail('local-central-mismatch', `${label}的本地文件头 CRC32 与中央目录不一致。`)
  }
  if (compressedSize !== entry.compressedSize) {
    fail('local-central-mismatch', `${label}的本地文件头压缩大小与中央目录不一致。`)
  }
  if (uncompressedSize !== entry.uncompressedSize) {
    fail('local-central-mismatch', `${label}的本地文件头解压大小与中央目录不一致。`)
  }

  const dataStart = offset + 30 + nameLength + extraLength
  const dataEnd = dataStart + compressedSize
  if (dataEnd > cdOffset) {
    fail('overlap', `${label}的数据与中央目录重叠或越界，已拒绝。`)
  }
  ensureRange(data, dataStart, compressedSize, `${label}的数据`)
  entry.dataStart = dataStart
  entry.dataEnd = dataEnd
  return dataEnd
}

function extractEntry(data, entry) {
  const label = `条目 ${quoteName(entry.name)}`
  if (entry.kind === 'directory') return Buffer.alloc(0)
  const compressed = data.subarray(entry.dataStart, entry.dataEnd)
  let output
  if (entry.method === 0) {
    if (compressed.length !== entry.uncompressedSize) {
      fail('size-mismatch', `${label}的大小与声明不一致，归档可能已损坏。`)
    }
    output = compressed
  } else {
    let result
    try {
      result = zlib.inflateRawSync(compressed, { maxOutputLength: MAX_JSON_SIZE, info: true })
    } catch (error) {
      if (error && error.code === 'ERR_BUFFER_TOO_LARGE') {
        fail('json-too-large', `${label}解压后超过 256 KiB 上限。`)
      }
      fail('decompress-failed', `解压${label}失败，压缩数据可能已损坏。`)
    }
    if (!result || !Buffer.isBuffer(result.buffer)) {
      fail('decompress-failed', `解压${label}失败，压缩数据可能已损坏。`)
    }
    if (
      result.engine &&
      typeof result.engine.bytesWritten === 'number' &&
      result.engine.bytesWritten !== compressed.length
    ) {
      fail('corrupt-deflate', `${label}的压缩数据包含多余字节或长度不一致。`)
    }
    output = result.buffer
  }
  if (output.length > MAX_JSON_SIZE) {
    fail('json-too-large', `${label}解压后超过 256 KiB 上限。`)
  }
  if (output.length !== entry.uncompressedSize) {
    fail('size-mismatch', `${label}的解压大小与声明不一致，归档可能已损坏。`)
  }
  if (crc32(output) !== entry.crc) {
    fail('crc-mismatch', `${label}的 CRC32 校验失败，归档可能已损坏。`)
  }
  return output
}

function assertNoDangerousKeys(root, label) {
  const seen = new WeakSet()
  const stack = [root]
  while (stack.length > 0) {
    const value = stack.pop()
    if (value === null || typeof value !== 'object') continue
    if (seen.has(value)) continue
    seen.add(value)
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        const item = value[index]
        if (item !== null && typeof item === 'object') stack.push(item)
      }
      continue
    }
    for (const key of Object.keys(value)) {
      if (DANGEROUS_KEYS.has(key)) {
        fail('dangerous-key', `${label} 包含不允许的键：${key}。`)
      }
      const child = value[key]
      if (child !== null && typeof child === 'object') stack.push(child)
    }
  }
}

function parseJsonObject(bytes, label) {
  let text = decodeUtf8(bytes, label)
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  let value
  try {
    value = JSON.parse(text)
  } catch {
    fail('invalid-json', `${label} 不是有效的 JSON。`)
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail('invalid-json-root', `${label} 的顶层必须是 JSON 对象。`)
  }
  assertNoDangerousKeys(value, label)
  return value
}

function stringifyJsonObject(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail('invalid-input', `${label} 必须是 JSON 对象。`)
  }
  assertNoDangerousKeys(value, label)
  let text
  try {
    text = JSON.stringify(value)
  } catch (error) {
    throw new DshuiArchiveError(
      'serialize-failed',
      `无法序列化 ${label}：对象可能包含循环引用或无法转换为 JSON 的值。`,
      { cause: error },
    )
  }
  if (typeof text !== 'string') {
    fail('serialize-failed', `无法序列化 ${label}：结果不是 JSON 文本。`)
  }
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length > MAX_JSON_SIZE) fail('json-too-large', `${label} 超过 256 KiB 上限。`)
  // 防止自定义 toJSON 绕过上面的危险键检查或把顶层变成非对象。
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new DshuiArchiveError('serialize-failed', `无法序列化 ${label}：结果不是有效的 JSON。`, {
      cause: error,
    })
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('invalid-input', `${label} 必须是 JSON 对象。`)
  }
  assertNoDangerousKeys(parsed, label)
  return bytes
}

// Internal writer for trusted build inputs only. External .dshui packages still
// go through packDshui/readDshui and their strict entry checks.
export function buildZip(files) {
  const localParts = []
  const centralParts = []
  let offset = 0
  for (const file of files) {
    const nameBytes = Buffer.from(file.name, 'utf8')
    const data = file.data
    const crc = crc32(data)
    let deflated
    try {
      deflated = zlib.deflateRawSync(data, { level: 9 })
    } catch (error) {
      throw new DshuiArchiveError('compression-failed', `压缩 ${file.name} 失败。`, { cause: error })
    }
    const useDeflate = deflated.length < data.length
    const method = useDeflate ? 8 : 0
    const compressed = useDeflate ? deflated : data
    if (
      compressed.length > 0xffffffff ||
      data.length > 0xffffffff ||
      nameBytes.length > 0xffff
    ) {
      fail('archive-too-large', '归档内容超出标准 ZIP 字段范围。')
    }

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(DOS_TIME, 10)
    local.writeUInt16LE(DOS_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(DOS_TIME, 12)
    central.writeUInt16LE(DOS_DATE, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)

    localParts.push(local, nameBytes, compressed)
    centralParts.push(central, nameBytes)
    offset += 30 + nameBytes.length + compressed.length
  }

  const centralDirectory = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralDirectory.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...localParts, centralDirectory, eocd])
}

/**
 * 读取 .dshui 归档，返回其中的 manifest 与 page 两个 JSON 对象。
 * 只接受标准 ZIP 的 store/deflate，所有校验都在内存中完成。
 */
export function readDshui(input) {
  const data = asBuffer(input, '归档数据')
  if (data.length === 0) fail('not-zip', '归档为空，不是有效的 .dshui 文件。')
  if (data.length > MAX_ARCHIVE_SIZE) {
    fail('archive-too-large', `归档大小 ${data.length} 字节，超过 512 KiB 上限。`)
  }

  const eocdOffset = findEocd(data)
  const diskNumber = data.readUInt16LE(eocdOffset + 4)
  const cdDisk = data.readUInt16LE(eocdOffset + 6)
  const entriesOnDisk = data.readUInt16LE(eocdOffset + 8)
  const totalEntries = data.readUInt16LE(eocdOffset + 10)
  const cdSize = data.readUInt32LE(eocdOffset + 12)
  const cdOffset = data.readUInt32LE(eocdOffset + 16)

  if (
    diskNumber === 0xffff ||
    cdDisk === 0xffff ||
    entriesOnDisk === 0xffff ||
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    fail('zip64', '归档使用了 ZIP64，不支持。')
  }
  if (diskNumber !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
    fail('multi-volume', '不支持多卷 ZIP 归档。')
  }

  const cdEnd = cdOffset + cdSize
  if (cdEnd > eocdOffset) {
    fail('corrupt-central-directory', '中央目录越界或与结束记录重叠，文件可能已损坏。')
  }
  if (cdEnd !== eocdOffset) {
    fail('corrupt-central-directory', '中央目录结束位置与结束记录不一致，文件可能包含多余数据或已损坏。')
  }

  const entries = parseCentralDirectory(data, cdOffset, cdSize, totalEntries)
  const manifestEntry = entries.find(entry => entry.name === 'manifest.json')
  const pageEntry = entries.find(entry => entry.name === 'pages/main.json')
  if (!manifestEntry || !pageEntry) {
    fail('missing-files', '归档必须包含根目录 manifest.json 与 pages/main.json。')
  }

  const sorted = [...entries].sort((left, right) => left.localOffset - right.localOffset)
  let cursor = 0
  for (const entry of sorted) {
    cursor = parseLocalHeader(data, entry, cursor, cdOffset)
  }
  if (cursor !== cdOffset) {
    fail('layout-gap', '本地条目结束位置与中央目录不一致，归档可能包含间隙、重叠或多余数据。')
  }

  const manifest = parseJsonObject(extractEntry(data, manifestEntry), 'manifest.json')
  const ids = pageOrder(manifest)
  const allowed = new Set(ids.map(id => 'pages/'+id+'.json'))
  for (const {name} of entries) {
    if (name !== 'manifest.json' && name !== 'pages/' && !allowed.has(name))
      fail('unsupported-entry','发现清单未声明的不允许的条目 '+quoteName(name))
  }
  const page = parseJsonObject(extractEntry(data, pageEntry), 'pages/main.json')
  if (ids.length === 1) return {manifest, page}
  const pages = {}
  for (const id of ids.slice(1)) {
    const name = 'pages/'+id+'.json'
    const entry = entries.find(item => item.name === name)
    if (!entry) fail('missing-files','缺少 '+name)
    pages[id] = parseJsonObject(extractEntry(data, entry), name)
  }
  return {manifest, page, pages}
}

/**
 * 将 manifest 与 page 打包为标准 ZIP Buffer。
 * 子页面按照清单中的顺序写入。
 */
export function packDshui(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    fail('invalid-input', 'packDshui 需要包含 manifest 与 page 的对象。')
  }
  const manifestBytes = stringifyJsonObject(input.manifest, 'manifest.json')
  const pageBytes = stringifyJsonObject(input.page, 'pages/main.json')
  const extra = pageOrder(input.manifest).slice(1)
  const pages = input.pages ?? {}
  if (Object.keys(pages).length !== extra.length || extra.some(id => !Object.hasOwn(pages,id)))
    fail('invalid-pages','子页面与 manifest.pages 不一致。')
  const archive = buildZip([
    { name: 'manifest.json', data: manifestBytes },
    { name: 'pages/main.json', data: pageBytes },
    ...extra.map(id => ({name:'pages/'+id+'.json', data:stringifyJsonObject(pages[id],'pages/'+id+'.json')})),
  ])
  if (archive.length > MAX_ARCHIVE_SIZE) {
    fail('archive-too-large', `打包后的归档大小为 ${archive.length} 字节，超过 512 KiB 上限。`)
  }
  return archive
}

// The outer file is a bounded data envelope. Preserve the exact ZIP bytes for
// extraction and verify the skin with the same parser as the importing client.
export function readDistribution(bytes) {
  if (bytes[0] !== 0x7b) return {bundle:readDshui(bytes), archive:bytes}
  if (bytes.length > MAX_SUITE_SIZE) fail('suite-limit','组合包超过 3 MiB。')
  const doc = parseJsonObject(bytes,'组合包')
  if (doc.schema !== 'dsh-pack' || doc.version !== 1 || Object.keys(doc).length !== 4 ||
      typeof doc.archive !== 'string' || doc.archive.length > 699052 || !doc.skin)
    fail('invalid-suite','组合包格式不正确。')
  const archive = Buffer.from(doc.archive,'base64')
  if (archive.toString('base64') !== doc.archive) fail('invalid-suite','内嵌页面包编码不正确。')
  const bundle = readDshui(archive)
  let skin
  try { skin = skinPack.parse(JSON.stringify(doc.skin)) }
  catch (error) { fail('invalid-skin','配套皮肤校验失败 · '+error.message) }
  return {bundle, archive, skin}
}

export function packDistribution(archive, skinText) {
  let skin
  try { skin = skinPack.parse(skinText) }
  catch (error) { fail('invalid-skin','配套皮肤校验失败 · '+error.message) }
  const bytes = Buffer.from(JSON.stringify({schema:'dsh-pack',version:1,archive:archive.toString('base64'),skin}))
  readDistribution(bytes)
  return bytes
}
