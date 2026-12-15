'use strict'

// Run the ArkTS client against the gateway's real pairing service. Only the
// device SDK boundary is simulated. No peer, credential or host is external.
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

const util = {
  TextEncoder: class { encodeInto(text) { return Buffer.from(text) } },
  TextDecoder: { create: (...args) => ({ decodeToString: data => new TextDecoder(...args).decode(data) }) },
  Base64Helper: class {
    encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64') }
    decodeSync(text) { return Buffer.from(text, 'base64') }
  },
}

const cryptoFramework = {
  createRandom: () => ({ generateRandomSync: n => ({ data: crypto.randomBytes(n) }) }),
  createAsyKeyGenerator: () => ({
    generateKeyPair() {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      return { priKey: { privateKey, clearMem() {} },
        pubKey: { getEncoded: () => ({ data: publicKey.export({ format: 'der', type: 'spki' }) }) } }
    },
    convertKey({ data }) {
      return { pubKey: crypto.createPublicKey({ key: data, format: 'der', type: 'spki' }) }
    },
  }),
  createKeyAgreement: () => ({
    generateSecret: ({ privateKey }, publicKey) => ({ data: crypto.diffieHellman({ privateKey, publicKey }) }),
  }),
  createSymKeyGenerator: () => ({
    convertKeySync: ({ data }) => ({ bytes: Buffer.from(data), clearMem() { this.bytes.fill(0) } }),
  }),
  createMd(algorithm) {
    const hash = crypto.createHash(algorithm)
    return { updateSync: ({ data }) => hash.update(data), digestSync: () => ({ data: hash.digest() }) }
  },
  createMac(algorithm) {
    let mac
    return { initSync(key) { mac = crypto.createHmac(algorithm, key.bytes) },
      updateSync: ({ data }) => mac.update(data), doFinalSync: () => ({ data: mac.digest() }) }
  },
  CryptoMode: { DECRYPT_MODE: 'decrypt' },
  createCipher() {
    let cipher
    return {
      initSync(mode, key, { iv, aad, authTag }) {
        cipher = crypto.createDecipheriv('aes-256-gcm', key.bytes, iv.data)
        cipher.setAAD(aad.data)
        cipher.setAuthTag(authTag.data)
      },
      doFinalSync: ({ data }) => ({ data: Buffer.concat([cipher.update(data), cipher.final()]) }),
    }
  },
}

module.exports = function harmonyLanClient(request) {
  const read = name => fs.readFileSync(path.join(__dirname, '../../harmonyos-next/entry/src/main/ets/services', name), 'utf8')
    .replace(/^import .*$/gm, '').replace(/\bexport /g, '')
  const http = { RequestMethod: { POST: 'POST' }, HttpDataType: { STRING: 'string' },
    createHttp: () => ({ request, destroy() {} }) }
  const sdk = Function('http', 'util', 'cryptoFramework', stripTypeScriptTypes(
    read('Diagnostics.ets') + '\n' + read('LanDiscoveryProtocol.ets') + '\n' + read('LanPairing.ets')) + '\nreturn new LanPairing()')
  return sdk(http, util, cryptoFramework)
}
