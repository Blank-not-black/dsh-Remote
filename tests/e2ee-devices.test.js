'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {generateIdentity,rotateIdentity,loadIdentity}=require('../relay/e2ee-identity.cjs')
const {DeviceStore}=require('../relay/e2ee-devices.cjs')
const {validatePairing}=require('../relay/e2ee-channel.cjs')
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-devices-'));fs.mkdirSync(path.join(root,'e2ee'),{mode:0o700});t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const identity=generateIdentity();return {root,identity,store:new DeviceStore(root,identity)}}
const args={label:'My Android',expiresAt:Date.now()+86400000,publicUrl:'https://alpha.relay.test'}
test('devices have independent inner and outer secrets; only hashes persist and no secret enters lists',t=>{
 const {root,identity,store}=fixture(t),a=store.create(args).pairing,b=store.create(args).pairing
 assert.notEqual(a.routeToken,b.routeToken);assert.notEqual(a.deviceSecret,b.deviceSecret)
 assert.equal(validatePairing(a).deviceId,a.deviceId)
 const persisted=fs.readFileSync(path.join(root,'e2ee/devices.json'),'utf8'),listing=JSON.stringify(store.list())
 for(const p of [a,b])for(const secret of [p.routeToken,p.deviceSecret]){assert.ok(!persisted.includes(secret));assert.ok(!listing.includes(secret))}
 assert.equal(store.list()[0].firstPublicAccessAt,null)
 store.rememberPublicAccess(a.deviceId)
 const restarted=new DeviceStore(root,identity)
 assert.ok(restarted.list()[0].firstPublicAccessAt>=store.list()[0].createdAt)
 assert.equal(restarted.list()[1].firstPublicAccessAt,null)
 assert.equal(restarted.authorize(a.deviceId+'.'+a.deviceSecret),a.deviceId)
 assert.throws(()=>restarted.authorize(a.deviceId+'.'+b.deviceSecret),/RELAY_DEVICE_UNAUTHORIZED/)
 restarted.revoke(a.deviceId);assert.throws(()=>restarted.authorize(a.deviceId+'.'+a.deviceSecret),/RELAY_DEVICE_UNAUTHORIZED/)
 assert.equal(restarted.authorize(b.deviceId+'.'+b.deviceSecret),b.deviceId)
})
test('expired devices, changed identities, corrupt stores and byte budgets fail closed',t=>{
 const {root,store}=fixture(t),p=store.create(args).pairing
 store.save({...store.state,devices:store.state.devices.map(d=>({...d,expiresAt:Date.now()-1}))})
 assert.throws(()=>store.authorize(p.deviceId+'.'+p.deviceSecret),/RELAY_DEVICE_UNAUTHORIZED/)
 assert.throws(()=>validatePairing({...p,expiresAt:Date.now()-1}),/INVALID_E2EE_DEVICE_PAIRING/)
 assert.throws(()=>new DeviceStore(root,generateIdentity()),/E2EE_DEVICE_STATE_INVALID/)
 for(let i=0;i<65;i++)store.create(args)
 assert.equal(new DeviceStore(root,store.identity).routes().length,65)
 const until=Date.now()+100
 assert.ok(store.routes(until).every(d=>d.expiresAt<=until))
 assert.ok(store.routes().every(d=>d.expiresAt>until))
 const unchanged=fs.readFileSync(store.file)
 assert.throws(()=>store.save({...store.state,devices:Array(1200).fill(store.state.devices[0])}),/E2EE_DEVICE_STORAGE_FULL/)
 assert.deepEqual(fs.readFileSync(store.file),unchanged)
 fs.writeFileSync(path.join(root,'e2ee/devices.json'),'{bad')
 assert.throws(()=>new DeviceStore(root,store.identity),/E2EE_DEVICE_STATE_INVALID/)
})
test('explicit certificate rotation recovers expired identity and invalidates every existing device',t=>{
 const {root,identity,store}=fixture(t),p=store.create(args).pairing
 fs.writeFileSync(path.join(root,'e2ee/identity.json'),JSON.stringify(generateIdentity(Date.now()-400*86400000)))
 assert.throws(()=>loadIdentity(root))
 const next=rotateIdentity(root),fresh=new DeviceStore(root,next)
 assert.notEqual(next.certificate,identity.certificate);assert.equal(fresh.list().length,0)
 assert.throws(()=>fresh.authorize(p.deviceId+'.'+p.deviceSecret),/RELAY_DEVICE_UNAUTHORIZED/)
})
