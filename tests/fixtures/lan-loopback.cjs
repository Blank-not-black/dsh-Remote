'use strict'

// Child preload for a wildcard gateway. Keep HTTP and UDP strictly local even
// when exercising the production listener's non-loopback discovery policy.
require('node:os').networkInterfaces = () => JSON.parse(process.env.DSH_TEST_LAN_INTERFACES || '{}')
for (const [prototype, method] of [[require('node:net').Server.prototype, 'listen'], [require('node:dgram').Socket.prototype, 'bind']]) {
  const original = prototype[method]
  prototype[method] = function (...args) {
    if (args[1] === '0.0.0.0') args[1] = '127.0.0.1'
    return original.apply(this, args)
  }
}
