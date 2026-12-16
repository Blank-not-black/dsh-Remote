'use strict'

const CHILD_STOP_TIMEOUT_MS = 2000

function childExited(child) {
  return !child || child.exitCode !== null || child.signalCode !== null
}

function waitForChildExit(child, timeoutMs) {
  // exitCode is only populated for a normal exit. A signal-terminated child
  // has exitCode === null and signalCode set, and its `exit` event is already
  // gone; waiting for it again would hang forever.
  if (childExited(child) || child.pid == null) return Promise.resolve(true)
  return new Promise(resolve => {
    let settled = false
    const done = value => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.removeListener('exit', onExit)
      child.removeListener('close', onExit)
      child.removeListener('error', onError)
      resolve(value)
    }
    const onExit = () => done(true)
    // A child 'error' (e.g. a failed kill) does not prove the process exited;
    // keep a guard so it cannot crash the runner, but keep waiting for exit.
    const onError = () => {}
    const timer = setTimeout(() => done(childExited(child) || child.pid == null), timeoutMs)
    child.once('exit', onExit)
    child.once('close', onExit)
    child.once('error', onError)
  })
}

function waitForChildStreams(child, timeoutMs) {
  const streams = [child?.stdout, child?.stderr].filter(stream => stream && !stream.destroyed && !stream.closed)
  if (!streams.length) return Promise.resolve()
  return new Promise(resolve => {
    let remaining = streams.length
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(done, timeoutMs)
    for (const stream of streams) stream.once('close', () => { if (--remaining === 0) done() })
  })
}

// Always reap the child and drop its pipes so a failed startup cannot keep the
// test runner alive. Windows maps both signals to TerminateProcess.
async function terminateChild(child, timeoutMs = CHILD_STOP_TIMEOUT_MS) {
  if (!child) return
  // A failed spawn has no pid: there is no OS process to signal or reap.
  if (!childExited(child) && child.pid != null) {
    try { child.kill('SIGTERM') } catch {}
    if (!(await waitForChildExit(child, timeoutMs))) {
      try { child.kill('SIGKILL') } catch {}
      await waitForChildExit(child, timeoutMs)
    }
  }
  // Let the final buffered stderr lines drain into logs() before dropping pipes.
  await waitForChildStreams(child, 200)
  try { child.stdout?.destroy() } catch {}
  try { child.stderr?.destroy() } catch {}
}

module.exports = { childExited, waitForChildStreams, terminateChild }
