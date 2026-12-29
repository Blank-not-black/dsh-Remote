'use strict'
const jsQR = require('../../public/jsqr.min.js')

function decode(matrix) {
  const scale = 5, width = (matrix.length + 8) * scale
  const rgba = new Uint8ClampedArray(width * width * 4).fill(255)
  for (let y = 0; y < matrix.length * scale; ++y) for (let x = 0; x < matrix.length * scale; ++x) {
    if (matrix[Math.floor(y / scale)][Math.floor(x / scale)] !== '1') continue
    const pixel = ((y + 4 * scale) * width + x + 4 * scale) * 4
    rgba.fill(0, pixel, pixel + 3)
  }
  return new URL(jsQR(rgba, width, width).data)
}

module.exports = decode
