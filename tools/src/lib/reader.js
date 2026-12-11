/**
 * Cursor over a byte buffer with the little/big-endian helpers the L2
 * formats need. FORM/section headers are big-endian; almost everything
 * inside a section is little-endian.
 */
export class Reader {
  /** @param {Uint8Array} bytes */
  constructor(bytes, pos = 0) {
    this.bytes = bytes
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    this.pos = pos
  }

  get length() {
    return this.bytes.length
  }

  get remaining() {
    return this.bytes.length - this.pos
  }

  tell() {
    return this.pos
  }

  seek(pos) {
    this.pos = pos
    return this
  }

  skip(n) {
    this.pos += n
    return this
  }

  eof() {
    return this.pos >= this.bytes.length
  }

  u8() {
    return this.bytes[this.pos++]
  }

  i8() {
    const v = this.view.getInt8(this.pos)
    this.pos += 1
    return v
  }

  u16le() {
    const v = this.view.getUint16(this.pos, true)
    this.pos += 2
    return v
  }

  u16be() {
    const v = this.view.getUint16(this.pos, false)
    this.pos += 2
    return v
  }

  i16le() {
    const v = this.view.getInt16(this.pos, true)
    this.pos += 2
    return v
  }

  u32le() {
    const v = this.view.getUint32(this.pos, true)
    this.pos += 4
    return v
  }

  u32be() {
    const v = this.view.getUint32(this.pos, false)
    this.pos += 4
    return v
  }

  /** Fixed-length ASCII/latin1 tag, e.g. section names. */
  ascii(n) {
    let s = ''
    for (let i = 0; i < n; i++) s += String.fromCharCode(this.bytes[this.pos + i])
    this.pos += n
    return s
  }

  /** Raw byte slice, does not copy. */
  bytesSlice(n) {
    const s = this.bytes.subarray(this.pos, this.pos + n)
    this.pos += n
    return s
  }
}
