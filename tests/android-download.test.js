'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

test('Android encrypted download resumes an interrupted stream and refuses a changed file', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-download-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const fixture = join(dir, 'Interrupted.java')
  writeFileSync(fixture, String.raw`
package com.dshremote.app;
import java.io.*;
import java.net.*;
public class Interrupted implements ResumableDownload.Source {
  int opens, closed;
  boolean changed;
  public HttpURLConnection open() throws Exception {
    boolean second = ++opens > 1;
    return new HttpURLConnection(new URL("http://127.0.0.1/")) {
      public void connect() {}
      public void disconnect() {}
      public boolean usingProxy() { return false; }
      public int getResponseCode() {
        if (second && (!"bytes=3-".equals(getRequestProperty("Range")) ||
            !"\"a\"".equals(getRequestProperty("If-Range")))) throw new AssertionError();
        return second ? 206 : 200;
      }
      public String getHeaderField(String key) {
        if ("ETag".equals(key)) return second && changed ? "\"b\"" : "\"a\"";
        return "Content-Range".equals(key) ? "bytes 3-5/6" : null;
      }
      public long getContentLengthLong() { return second ? 3 : 6; }
      public InputStream getInputStream() {
        return new ByteArrayInputStream((second ? "def" : "abc").getBytes());
      }
    };
  }
  public void release(HttpURLConnection request) { closed++; }
  public void progress(long bytes) {}
  public static void main(String[] args) throws Exception {
    for (boolean changed : new boolean[]{false, true}) {
      Interrupted source = new Interrupted();
      source.changed = changed;
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      try {
        if (ResumableDownload.copy(source, out) != 6 || changed) throw new AssertionError();
      } catch (IOException error) { if (!changed) throw error; }
      if (source.closed != 2 || !out.toString().equals(changed ? "abc" : "abcdef")) throw new AssertionError();
    }
  }
}`)
  const options = { encoding: 'utf8', windowsHide: true }
  const compile = spawnSync('javac', ['-encoding','UTF-8','-d',dir,join(__dirname, '../android/app/src/main/java/com/dshremote/app/ResumableDownload.java'),fixture], options)
  if (compile.error?.code === 'ENOENT') return t.skip('JDK unavailable')
  assert.equal(compile.status, 0, compile.stderr)
  const run = spawnSync('java', ['-cp',dir,'com.dshremote.app.Interrupted'], options)
  assert.equal(run.status, 0, run.stderr)
})
