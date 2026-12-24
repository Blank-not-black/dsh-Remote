'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path')
const tls = require('node:tls'), net = require('node:net'), crypto = require('node:crypto')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { execFile } = require('node:child_process')
const exec = require('node:util').promisify(execFile)
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')

test('fixed local entrance accepts only pinned Android TLS over WebSocket, persists and revokes', async t => {
  const stack = await createRealisticStack()
  const { base, token, tmpRoot } = stack
  t.after(() => stack.stop())
  const call = (action, extra = {}) => fetch(base + '/admin/api/cloudflare', { method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'x-dsh-remote-client': 'admin' },
    body: JSON.stringify({ action: action === 'start' ? 'start-secure' : action, confirm: true, ...extra }) })
  for (const url of ['http://bad.test','https://localhost','https://a.test/?key=x','https://account@a.test','https://a.trycloudflare.com','https://127.0.0.1'])
    assert.equal((await call('start', { fixed:true, url })).status, 400)
  const probe = net.createServer()
  probe.listen(0,'127.0.0.1'); await once(probe,'listening')
  const port = probe.address().port
  await new Promise(done => probe.close(done))
  const url = 'https://phone.example.test'
  const start = async () => {
    const r = await call('start', { fixed:true, url, port })
    assert.equal(r.status, 200)
    for (let i=0; i<40; ++i) {
      try { if ((await fetch('http://127.0.0.1:'+port+'/health')).status === 404) return } catch {}
      await delay(50)
    }
    assert.fail('no encrypted listener')
  }
  await start()
  const { pairing: p } = await (await call('pair')).json()
  assert.equal(p.relayUrl, url + '/dsh/v1/encrypted')
  const cert = fs.readFileSync(path.join(__dirname,'fixtures/relay-test-cert.pem'))
  const key = fs.readFileSync(path.join(__dirname,'fixtures/relay-test-key.pem'))
  const observed = [], sockets = new Set()
  const edge = tls.createServer({ cert, key }, socket => {
    const upstream = net.connect(port,'127.0.0.1')
    for (const peer of [socket,upstream]) {
      sockets.add(peer)
      peer.on('error', () => peer.destroy())
      peer.on('close', () => { sockets.delete(peer); socket.destroy(); upstream.destroy() })
      peer.on('data', b => observed.push(b))
    }
    socket.pipe(upstream).pipe(socket)
  })
  edge.listen(0,'127.0.0.1'); await once(edge, 'listening')
  t.after(() => { for (const s of sockets) s.destroy(); edge.close() })
  const source = path.join(tmpRoot,'TunnelCheck.java')
  const opts = { cwd: tmpRoot, windowsHide:true, timeout:20000, env: { ...process.env, HOME:tmpRoot, USERPROFILE:tmpRoot, DSH_HOME:tmpRoot, DSH_REMOTE_FS_ROOT:tmpRoot, HTTP_PROXY:'', HTTPS_PROXY:'', ALL_PROXY:'', NO_PROXY:'*' } }
  fs.writeFileSync(source, `package com.dshremote.app;
import java.io.*;import java.net.*;import java.util.*;import java.security.*;import java.security.cert.*;import javax.net.ssl.*;
public class TunnelCheck {
 public static void main(String[] args) throws Exception {
  Properties p = new Properties();try(InputStream in=new FileInputStream(args[0])){p.load(in);}
  KeyStore ks=KeyStore.getInstance(KeyStore.getDefaultType());ks.load(null);
  ks.setCertificateEntry("fixture",CertificateFactory.getInstance("X.509").generateCertificate(new ByteArrayInputStream(Base64.getDecoder().decode(p.getProperty("ca")))));
  TrustManagerFactory tf=TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());tf.init(ks);
  SSLContext ctx=SSLContext.getInstance("TLS");ctx.init(null,tf.getTrustManagers(),new SecureRandom());SSLContext.setDefault(ctx);
  URI url=new URI(p.getProperty("url")); byte[] der=Base64.getDecoder().decode(p.getProperty("cert"));
  try { E2eeTls.open(url,p.getProperty("route"),der,p.getProperty("pin"),false); throw new AssertionError(); }
  catch(IOException e){ if(!"TUNNEL_ENCRYPTION_REQUIRED".equals(e.getMessage()))throw e; }
  try(E2eeProxy proxy=new E2eeProxy(url,p.getProperty("route"),der,p.getProperty("pin"),true,p.getProperty("device"),Long.parseLong(p.getProperty("expires")))){
    HttpURLConnection conn=(HttpURLConnection)new URL(proxy.base()+"/api/events.poll?kind=host&check=1&wait=0").openConnection();
    conn.setConnectTimeout(5000);conn.setReadTimeout(6000);conn.setRequestProperty("Authorization","Bearer tunnel-test-only");
    if(conn.getResponseCode()!=200)throw new Exception("HTTP "+conn.getResponseCode());
    String result=new String(conn.getInputStream().readAllBytes(),"UTF-8");conn.disconnect();
    if(!result.contains("check"))throw new Exception("missing poll response");
  }
  System.out.println("PINNED_OK");
 }
}`)
  await exec('javac',['-encoding','UTF-8','-d',tmpRoot, ...['E2eeTls.java','E2eeProxy.java','E2eeHttpDiagnostics.java'].map(f => path.join(__dirname,'../android/app/src/main/java/com/dshremote/app',f)), source], opts)
  const props = path.join(tmpRoot, 'loopback.properties')
  fs.writeFileSync(props,['url=https://localhost:'+edge.address().port+'/dsh/v1/encrypted','cert='+new crypto.X509Certificate(p.certificate).raw.toString('base64'),
    'ca='+new crypto.X509Certificate(cert).raw.toString('base64'),'route='+p.routeToken,'pin='+p.fingerprint,
    'device='+p.deviceId+'.'+p.deviceSecret,'expires='+p.expiresAt].join('\n'))
  const run = () => exec('java',['-Djava.net.preferIPv4Stack=true','-cp',tmpRoot,'com.dshremote.app.TunnelCheck',props],opts)
  assert.match((await run()).stdout,/PINNED_OK/)
  const wire = Buffer.concat(observed)
  assert.ok(wire.includes('Upgrade: websocket'))
  for (const secret of [p.deviceSecret, token, 'tunnel-test-only', '/api/events.poll']) assert.equal(wire.includes(secret),false)
  await call('stop'); await start()
  assert.match((await run()).stdout,/PINNED_OK/)
  assert.equal((await call('forget')).status,200)
  await assert.rejects(run())
  await call('stop')
})
