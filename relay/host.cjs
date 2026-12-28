'use strict'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { RelayClient, enroll, postRelay } = require('./client.cjs')
const { fault } = require('./registry.cjs')
const { loadIdentity, HOSTNAME } = require('./e2ee-identity.cjs')
const { createPairing } = require('./e2ee-channel.cjs')
const { E2eeEndpoint } = require('./e2ee-endpoint.cjs')
const { DeviceStore } = require('./e2ee-devices.cjs')
const { BASIC_UPLOAD_BYTES, BASIC_FILE_BYTES } = require('./basic-policy.cjs')
const DEFAULT_ORIGIN = 'https://relay-pilot.blankalwaysgoeson.site'

// Runs inside the gateway process: no launcher, scheduled task or runtime install.
class RelayHost {
  constructor({ root, gateway, origin = DEFAULT_ORIGIN, ca, e2eeEnabled }) {
    this.root = root; this.gateway = gateway; this.origin = origin; this.ca = ca
    this.file = path.join(root, 'connection.json'); this.keyFile = path.join(root, 'host-private.pem')
    this.legacyRoot = path.join(path.dirname(root), 'owner-preview')
    this.client = null; this.phase = 'disabled'; this.daily = null; this.updatedAt = null; this.busy = false
    this.config = null; this.error = ''
    this.e2eeOverride = e2eeEnabled; this.endpoint = null; this.e2eeFingerprint = ''; this.devices = null
    if (fs.existsSync(this.file)) {
      try { this.config = JSON.parse(fs.readFileSync(this.file, 'utf8')) }
      catch { this.phase = 'error'; this.error = 'LOCAL_STATE_INVALID' }
    }
    this.e2eeEnabled = e2eeEnabled ?? (this.config?.e2eeEnabled === true)
  }
  save(config) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const temp = this.file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp'
    try { fs.writeFileSync(temp, JSON.stringify(config) + '\n', { mode: 0o600, flag: 'wx' }); fs.renameSync(temp, this.file) }
    finally { try { fs.unlinkSync(temp) } catch {} }
    this.config = config
  }
  e2eeAllowed() {
    // Encryption is independent of file-transfer and quota entitlements.
    return !!this.config && !this.config.detached && this.e2eeOverride !== false
  }
  enrollmentFingerprint() {
    fs.mkdirSync(this.root,{recursive:true,mode:0o700})
    if(!fs.existsSync(this.keyFile)){
      const pair=crypto.generateKeyPairSync('ed25519')
      fs.writeFileSync(this.keyFile,pair.privateKey.export({format:'pem',type:'pkcs8'}),{flag:'wx',mode:0o600})
    }
    const key=crypto.createPublicKey(crypto.createPrivateKey(fs.readFileSync(this.keyFile)))
    return crypto.createHash('sha256').update(key.export({format:'pem',type:'spki'})).digest('hex')
  }
  regularQuotaAvailable() {
    return (this.daily?.unlimited || this.daily?.remainingBytes > 0) && this.daily.resetsAt > Date.now()
  }
  fullFileAccess() {
    return this.daily?.fileTransfer === true && this.daily.resetsAt > Date.now()
  }
  uploadLimit(req, filePage = false) {
    return this.isRelayRequest(req) && this.config?.quotaPeriod === 'month' && !this.fullFileAccess()
      ? (filePage ? BASIC_FILE_BYTES : BASIC_UPLOAD_BYTES) : null
  }
  status() {
    const config = this.config?.detached ? null : this.config
    let phase = this.phase
    const e2eeAllowed = this.e2eeAllowed()
    if (config && Date.now() >= config.expiresAt) phase = 'expired'
    else if (config?.enabled && this.daily?.exhausted && (this.e2eeEnabled || !this.daily.fallbackRemainingBytes)) phase = 'quota-exceeded'
    else if (config?.enabled && this.daily?.unavailable) phase = 'quota-unavailable'
    const daily = this.daily?.unlimited
      ? { unlimited: true, period: this.daily.period, usedBytes: this.daily.usedBytes,
          resetsAt: this.daily.resetsAt, fileTransfer: true }
      : this.daily
    return { supported: true, enabled: !!config?.enabled, configured: !!config, phase,
      publicUrl: config?.publicUrl || '', expiresAt: config?.expiresAt || null,
      ...(['early-test','afdian-31'].includes(config?.displayPlan) ? { displayPlan: config.displayPlan } : {}),
      fingerprint: config?.fingerprint || '', daily, usageUpdatedAt: this.updatedAt,
      quotaPending: !!config?.enabled && !this.daily, error: this.error,
      quotaPeriod: config?.quotaPeriod || 'day', fileTransfer: config?.quotaPeriod === 'month' ? this.daily?.fileTransfer === true : config?.fileTransfer !== false,
      e2ee: { allowed: e2eeAllowed, enabled: e2eeAllowed && this.e2eeEnabled, configured: e2eeAllowed && !!this.endpoint, fingerprint: e2eeAllowed ? this.e2eeFingerprint : '', deviceCount: e2eeAllowed ? this.devices?.routes().length || 0 : 0 },
      server: this.origin, busy: this.busy, legacyAvailable: !config && !!this.legacy(),
      activationImport: true, ...(config?.activationId ? { activationId: config.activationId } : {}) }
  }
  legacy() {
    try {
      const config = JSON.parse(fs.readFileSync(path.join(this.legacyRoot,'connection.json'),'utf8'))
      if (config.tunnelOrigin !== this.origin || config.expiresAt <= Date.now() || !fs.existsSync(path.join(this.legacyRoot,'host-private.pem'))) return null
      return config
    } catch { return null }
  }
  startSaved() {
    if (this.config?.enabled) {
      try { this.start() } catch { this.phase = 'error'; this.error = 'LOCAL_STATE_INVALID' }
    }
  }
  start() {
    this.stop()
    this.daily = null
    if (!this.config || !fs.existsSync(this.keyFile)) throw fault('HOST_NOT_CONFIGURED', 409)
    if (this.config.expiresAt <= Date.now()) { this.phase = 'expired'; return }
    // Only the operator-configured service is allowed, never a target supplied by a browser.
    if (this.config.tunnelOrigin !== this.origin) throw fault('RELAY_SERVER_MISMATCH', 409)
    this.e2eeEnabled = this.e2eeAllowed() && (this.e2eeOverride ?? (this.config.e2eeEnabled === true))
    let e2ee
    if (this.e2eeEnabled) {
      const identity = loadIdentity(this.root)
      this.devices = new DeviceStore(this.root, identity)
      const policy = this.config.quotaPeriod === 'month' ? 'sponsor-basic'
        : this.config.quotaPeriod !== 'month' && Number(this.config.dailyLimitBytes) > 0 ? 'standard' : null
      if (!policy) throw fault('E2EE_POLICY_REQUIRED')
      const { gatewayAddress } = require('./client.cjs')
      this.endpoint = new E2eeEndpoint({ identity, target: gatewayAddress(this.gateway), policy, expiresAt: this.config.expiresAt, devices: this.devices,
        allowFiles: () => this.fullFileAccess(), allowSmallUploads: () => this.regularQuotaAvailable(),
        requireFileLane: () => Number(this.daily?.basicReserveBytes) > 0 })
      const endpoint = this.endpoint
      e2ee = { routeTokenHash: crypto.createHash('sha256').update(identity.routeToken).digest('hex'), devices: this.devices.routes(this.config.expiresAt), policy, allowPlain: true, fileLane: true,
        accept: (...args) => endpoint.accept(...args), acceptPlain: (...args) => endpoint.acceptPlain(...args) }
      const pairing = createPairing(identity.certificate, HOSTNAME)
      this.e2eeFingerprint = pairing.fingerprint
      // Shared prototype credentials are no longer usable or exported.
      fs.rmSync(path.join(this.root, 'e2ee', 'pairing.json'), {force:true})
    }
    const client = new RelayClient({ ...this.config, gateway: this.gateway, privateKey: fs.readFileSync(this.keyFile), ca: this.ca, e2ee })
    this.client = client; this.phase = 'connecting'; this.error = ''
    client.on('status', status => { if (this.client === client) this.phase = status })
    client.on('authorization', authorization => {
      if (this.client !== client) return
      const monthly = this.config?.quotaPeriod === 'month'
      if (!monthly && !['early-test','afdian-31'].includes(authorization.displayPlan)) return
      const { expiresAt } = authorization
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || expiresAt > 8.64e15) return
      if (!monthly && this.config.displayPlan !== authorization.displayPlan || this.config.expiresAt !== expiresAt) {
        try { this.save({ ...this.config, ...(!monthly ? { displayPlan: authorization.displayPlan } : {}), expiresAt }) }
        catch { this.error = 'LOCAL_STATE_WRITE_FAILED'; return }
      }
      client.expiresAt = expiresAt
      if (this.endpoint) this.endpoint.expiresAt = expiresAt
    })
    client.on('usage', daily => {
      if (this.client !== client) return
      this.daily = daily; this.updatedAt = Date.now()
    })
    client.start()
  }
  stop() { const client = this.client; this.client = null; client?.stop(); this.endpoint?.close(); this.endpoint = null; this.phase = 'disabled' }
  isRelayRequest(req) { return require('./gateway-sockets.cjs').contains(req) }
  deviceStatus() { return { ...this.status(), devices: this.devices?.list() || [] } }
  pairingActivity() {
    return (this.devices?.list() || []).filter(device => device.active)
      .map(({setupId, createdAt, firstPublicAccessAt}) => ({setupId, createdAt, firstPublicAccessAt}))
  }
  async changeDevice(value) {
    if (this.busy) throw fault('RELAY_OPERATION_BUSY',409)
    if (!this.config) throw fault('HOST_NOT_CONFIGURED',409)
    if (this.e2eeOverride === false && ['enable-encryption','rotate-identity'].includes(value.action)) throw fault('E2EE_DISABLED_BY_POLICY',409)
    this.busy = true
    try {
      if (value.action === 'enable-encryption') {
        this.e2eeOverride = undefined
        this.save({...this.config,e2eeEnabled:true})
      } else if (value.action === 'rotate-identity') {
        if (value.confirm !== 'REPAIR_ALL_DEVICES') throw fault('E2EE_CONFIRMATION_REQUIRED')
        this.stop(); require('./e2ee-identity.cjs').rotateIdentity(this.root)
        this.devices = null; this.e2eeFingerprint = ''; this.e2eeOverride = undefined
        this.save({...this.config,e2eeEnabled:true})
      } else {
        if (!this.e2eeEnabled || !this.devices) throw fault('E2EE_NOT_CONFIGURED',409)
        if (value.action === 'create-device') {
          const days = Number(value.days)
          if (!Number.isInteger(days) || days < 1 || days > 30) throw fault('INVALID_DEVICE')
          const identity = loadIdentity(this.root)
          const expiresAt = Math.min(this.config.expiresAt, Date.parse(new crypto.X509Certificate(identity.certificate).validTo), Date.now()+days*86400000)
          const result = this.devices.create({label:value.label,expiresAt,publicUrl:this.config.publicUrl,setupId:value.setupId})
          if (this.config.enabled) this.start()
          return {...this.deviceStatus(),...result}
        } else if (value.action === 'revoke-device') this.devices.revoke(value.id)
        else throw fault('INVALID_RELAY_ACTION')
      }
      if (this.config.enabled) this.start()
      else if (this.config.e2eeEnabled) {
        const identity=loadIdentity(this.root);this.devices=new DeviceStore(this.root,identity)
        this.e2eeEnabled=true;this.e2eeFingerprint=createPairing(identity.certificate,HOSTNAME).fingerprint
      }
      return this.deviceStatus()
    } finally {this.busy=false}
  }
  treeSignature(id, binding) {
    if (!this.config || this.config.grantId !== id || this.config.tunnelOrigin !== this.origin || !fs.existsSync(this.keyFile))
      throw fault('HOST_NOT_CONFIGURED', 409)
    return crypto.sign(null, Buffer.from(JSON.stringify(['dsh-relay-tree-v1', id, binding])),
      fs.readFileSync(this.keyFile)).toString('base64url')
  }
  async billingAccess() {
    const config = this.config
    if (!config || !fs.existsSync(this.keyFile)) throw fault('HOST_NOT_CONFIGURED', 409)
    if (this.busy || this.billingBusy) throw fault('RELAY_OPERATION_BUSY', 409)
    if (config.tunnelOrigin !== this.origin) throw fault('RELAY_SERVER_MISMATCH', 409)
    const { grantId } = config
    if (!/^[a-f0-9]{16}$/.test(grantId)) throw fault('HOST_NOT_CONFIGURED', 409)
    this.billingBusy = true
    try {
      const { nonce } = await postRelay(this.origin, '/sponsor/api/host/challenge', { grantId }, this.ca)
      if (typeof nonce !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(nonce)) throw fault('INVALID_SERVER_RESPONSE', 502)
      const proof = Buffer.from(JSON.stringify(['dsh-host-billing-v1', grantId, nonce]))
      const signature = crypto.sign(null, proof, fs.readFileSync(this.keyFile)).toString('base64url')
      const result = await postRelay(this.origin, '/sponsor/api/host/access', { grantId, nonce, signature }, this.ca)
      if (this.config?.grantId !== grantId || this.config?.fingerprint !== config.fingerprint || this.busy) throw fault('RELAY_OPERATION_BUSY', 409)
      if (!/^R[A-F0-9]{16}$/.test(result?.id) || !/^hr1\.[A-Za-z0-9_-]{43}$/.test(result?.token)) throw fault('INVALID_SERVER_RESPONSE', 502)
      return { id: result.id, token: result.token }
    } finally { this.billingBusy = false }
  }
  async detach(id) {
    if (this.config?.grantId !== id || this.config.detached) return
    await this.change('disable')
    if (this.config?.grantId !== id || this.config.enabled) throw fault('HOST_CHANGED', 409)
    this.save({ ...this.config, detached: true })
    this.daily = null; this.updatedAt = null
  }
  async change(action, key, activationId) {
    if (this.busy) throw fault('RELAY_OPERATION_BUSY', 409)
    this.busy = true
    try {
      if (action === 'import') {
        if (this.config) throw fault('HOST_ALREADY_CONFIGURED',409)
        const config=this.legacy()
        if (!config) throw fault('LEGACY_RELAY_UNAVAILABLE',409)
        const privateKey=fs.readFileSync(path.join(this.legacyRoot,'host-private.pem'))
        new RelayClient({...config,gateway:this.gateway,privateKey,ca:this.ca})
        const publicKey=crypto.createPublicKey(crypto.createPrivateKey(privateKey)).export({format:'pem',type:'spki'}).toString()
        fs.mkdirSync(this.root,{recursive:true,mode:0o700})
        if (fs.existsSync(this.keyFile)) fs.copyFileSync(this.keyFile,this.keyFile+'.before-import-'+crypto.randomBytes(8).toString('hex'),fs.constants.COPYFILE_EXCL)
        const temp=this.keyFile+'.'+crypto.randomBytes(8).toString('hex')+'.tmp'
        try { fs.writeFileSync(temp,privateKey,{flag:'wx',mode:0o600});fs.renameSync(temp,this.keyFile) }
        finally { try { fs.unlinkSync(temp) } catch {} }
        this.save({...config,fingerprint:crypto.createHash('sha256').update(publicKey).digest('hex'),enabled:true})
        // The old launcher observes this file and exits normally. Never kill a PID
        // supplied by a browser or terminate the user's DSH/gateway processes.
        fs.writeFileSync(path.join(this.legacyRoot,'stop.request'),'stop\n',{mode:0o600})
        await new Promise(resolve=>setTimeout(resolve,700))
        this.start()
      } else if (action === 'enroll' || action === 'activate-file') {
        const code = String(key || '').trim()
        const imported = action === 'activate-file'
        const match = (imported ? /^dsra_([a-f0-9]{16})\.[A-Za-z0-9_-]{43}$/ : /^dsrp_([a-f0-9]{16})\.[A-Za-z0-9_-]{43}$/).exec(code)
        if (!match) throw fault('INVALID_AUTHORIZATION', 400)
        if (imported && this.config && !this.config.detached && this.config.grantId !== match[1]) throw fault('HOST_ALREADY_CONFIGURED', 409)
        const activationHash = imported ? crypto.createHash('sha256').update(code).digest('hex') : null
        if (activationHash && this.config?.activationHash === activationHash && this.config.enabled) return this.status()
        fs.mkdirSync(this.root, { recursive: true, mode: 0o700 })
        if (!fs.existsSync(this.keyFile)) {
          const pair = crypto.generateKeyPairSync('ed25519')
          fs.writeFileSync(this.keyFile, pair.privateKey.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 })
        }
        const privateKey = crypto.createPrivateKey(fs.readFileSync(this.keyFile))
        const publicKey = crypto.createPublicKey(privateKey).export({ format: 'pem', type: 'spki' }).toString()
        const config = await enroll(this.origin, code, publicKey, this.ca)
        // Construct before replacing a working configuration; a malformed response cannot disable it.
        new RelayClient({ ...config, gateway: this.gateway, privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }), ca: this.ca })
        if (config.tunnelOrigin !== this.origin || new URL(config.publicUrl).protocol !== 'https:') throw fault('INVALID_SERVER_RESPONSE', 502)
        this.save({ ...config, fingerprint: crypto.createHash('sha256').update(publicKey).digest('hex'), enabled: true,
          e2eeEnabled: this.e2eeOverride ?? (this.config ? this.e2eeEnabled : false),
          ...(imported ? { activationId, activationHash } : {}) })
        this.daily = null; this.updatedAt = null; this.start()
      } else if (action === 'enable') {
        if (!this.config || this.config.detached) throw fault('HOST_NOT_CONFIGURED', 409)
        this.save({ ...this.config, enabled: true }); this.start()
      } else if (action === 'disable') {
        if (this.config) this.save({ ...this.config, enabled: false })
        // Allow the setting response to cross the tunnel before closing it.
        const client = this.client; this.client = null; this.phase = 'disabled'
        const endpoint = this.endpoint; this.endpoint = null
        const timer = setTimeout(() => { client?.stop(); endpoint?.close() }, 250); timer.unref?.()
      } else throw fault('INVALID_RELAY_ACTION', 400)
      return this.status()
    } finally { this.busy = false }
  }
}
module.exports = { AccountTree: require('./account-tree.cjs').AccountTree, RelayHost, DEFAULT_ORIGIN, QuickTunnel: require('./cloudflare.cjs').QuickTunnel }
