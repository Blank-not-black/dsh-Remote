'use strict'
const { createHash } = require('node:crypto')

const MAX_BYTES = 1024 * 1024
const nonempty = value => typeof value === 'string' && value.trim().length > 0

async function readResponse(response, signal) {
  const reader = response.body?.getReader()
  const cancel = () => reader?.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  try {
    if (signal.aborted || !response.ok || response.redirected || !reader ||
        Number(response.headers.get('content-length')) > MAX_BYTES) throw new Error()
    // Count decoded bytes even for compressed or chunked responses.
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let size = 0, text = ''
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BYTES) throw new Error()
      text += decoder.decode(value, { stream: true })
    }
    const result = JSON.parse(text + decoder.decode())
    if (result?.ec !== 200) throw new Error()
    return result.data
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}

function createAfdianApi({ userId, token, fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  if (!nonempty(userId) || !nonempty(token) || typeof fetchImpl !== 'function' ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 0x7fffffff) {
    throw new Error('AFDIAN_INVALID_CONFIG')
  }

  async function request(method, fields) {
    const controller = new AbortController()
    const { signal } = controller
    let timer
    try {
      const params = JSON.stringify(fields)
      const ts = Math.floor(Date.now() / 1000)
      // Afdian signs the exact JSON string sent in params, with sorted outer keys.
      const sign = createHash('md5').update(token + 'params' + params + 'ts' + ts + 'user_id' + userId).digest('hex')
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new Error())
        }, timeoutMs)
      })
      const send = async () => {
        const response = await fetchImpl('https://afdian.com/api/open/' + method, {
          method: 'POST', redirect: 'error', signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ user_id: userId, params, ts, sign })
        })
        return readResponse(response, signal)
      }
      return await Promise.race([send(), deadline])
    } catch {
      // Never propagate upstream messages, debug payloads, or transport errors.
      throw new Error(signal.aborted ? 'AFDIAN_TIMEOUT' : 'AFDIAN_REQUEST_FAILED')
    } finally {
      clearTimeout(timer)
    }
  }

  async function orders(fields) {
    const data = await request('query-order', fields)
    if (!Array.isArray(data?.list) || !data.list.every(item => nonempty(item?.out_trade_no))) {
      throw new Error('AFDIAN_INVALID_RESPONSE')
    }
    return data.list
  }

  return {
    async ping() {
      // The live API rejects an empty JSON object even on ping.
      await request('ping', { page: 1 })
      return true
    },
    async getOrder(outTradeNo) {
      if (!nonempty(outTradeNo) || /[,\s]/.test(outTradeNo)) throw new Error('AFDIAN_INVALID_ORDER')
      const list = await orders({ page: 1, out_trade_no: outTradeNo })
      return list.find(item => item.out_trade_no === outTradeNo) ?? null
    },
    async listOrders(page = 1) {
      if (!Number.isSafeInteger(page) || page < 1) throw new Error('AFDIAN_INVALID_PAGE')
      return orders({ page })
    }
  }
}

module.exports = { createAfdianApi }
