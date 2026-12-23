// Bounded WOFF2 -> sfnt reconstruction (HIS v16 group 2 + v17 review;
// normative source: W3C WOFF2 TR, saved copy in the packet workspace).
// Implements the glyf/loca inverse transform (transform version 0), the
// hmtx inverse transform (version 1), null-transform passthrough for every
// other table, and full sfnt reassembly with recomputed per-table
// checksums and the head checkSumAdjustment fixup. EVERY stream read is
// bounds-checked against the decompressed buffer and every allocation is
// sized from validated counts before use; any inconsistency throws
// Woff2ReconstructError and the caller fails acquisition closed. The REAL
// reconstructed size replaces the directory-declared origLength sum for
// expansion accounting - per spec a reconstructed glyf may legitimately
// differ from its origLength.

export class Woff2ReconstructError extends Error {}

export interface Woff2TableEntry {
  tag: string;
  transformed: boolean;
  origLength: number;
  storedLength: number;
  streamOffset: number; // byte offset into the decompressed stream
}

const MAX_POINTS_PER_GLYPH = 1 << 16;
const MAX_COMPONENTS_PER_GLYPH = 1024;

function fail(msg: string): never {
  throw new Woff2ReconstructError(msg);
}

// 255UInt16 (W3C WOFF2 TR, "255UInt16 Data Type" table): Code < 253 ->
// value = Code [0..252]; Code == 255 -> ONE more byte, value = 253 +
// byte [253..508]; Code == 254 -> ONE more byte, value = 506 + byte
// [506..761]; Code == 253 -> TWO more bytes as UInt16BE [0..65535].
// (Codes 253 and 255 are EASY to swap - the table above is the normative
// source, verified against the saved TR copy.)
function read255UInt16(buf: Buffer, pos: number, end: number): { value: number; next: number } {
  if (pos >= end) fail("255UInt16 out of range");
  const b = buf[pos];
  if (b <= 252) return { value: b, next: pos + 1 };
  if (b === 255) {
    if (pos + 2 > end) fail("255UInt16 out of range");
    return { value: 253 + buf[pos + 1], next: pos + 2 };
  }

  if (b === 254) {
    if (pos + 2 > end) fail("255UInt16 out of range");
    return { value: 506 + buf[pos + 1], next: pos + 2 };
  }

  // b === 253
  if (pos + 3 > end) fail("255UInt16 out of range");
  return { value: buf.readUInt16BE(pos + 1), next: pos + 3 };
}

// Triplet coordinate decode (WOFF2 sec. 5.2). The flag's MSB is the
// on-curve bit (0 = on-curve); the remaining 7 bits select the packing.
function decodePoint(flag: number, glyph: Buffer, pos: number, end: number): { dx: number; dy: number; next: number } {
  if (flag < 10) {
    // xbits 0, ybits 8: dx = 0; dy = sign * (base + byte)
    if (pos + 1 > end) fail("glyph stream out of range");
    const base = [0, 0, 256, 256, 512, 512, 768, 768, 1024, 1024][flag];
    const v = base + glyph[pos];
    return { dx: 0, dy: flag % 2 === 0 ? -v : v, next: pos + 1 };
  }

  if (flag < 20) {
    if (pos + 1 > end) fail("glyph stream out of range");
    const i = flag - 10;
    const base = [0, 0, 256, 256, 512, 512, 768, 768, 1024, 1024][i];
    const v = base + glyph[pos];
    return { dx: i % 2 === 0 ? -v : v, dy: 0, next: pos + 1 };
  }

  if (flag < 84) {
    // xbits 4, ybits 4: one byte, X in the high nibble
    if (pos + 1 > end) fail("glyph stream out of range");
    const i = flag - 20;
    const base = [1, 17, 33, 49];
    const dxBase = base[Math.floor(i / 16)];
    const dyBase = base[Math.floor((i % 16) / 4)];
    const sx = i % 4 === 0 || i % 4 === 2 ? -1 : 1; // (-,-) (+,-) (-,+) (+,+)
    const sy = i % 4 < 2 ? -1 : 1;
    const byte = glyph[pos];
    return { dx: sx * (dxBase + (byte >> 4)), dy: sy * (dyBase + (byte & 0x0f)), next: pos + 1 };
  }

  if (flag < 120) {
    // xbits 8, ybits 8: two bytes
    if (pos + 2 > end) fail("glyph stream out of range");
    const i = flag - 84;
    const base = [1, 257, 513];
    const dxBase = base[Math.floor(i / 12)];
    const dyBase = base[Math.floor((i % 12) / 4)];
    const sx = i % 4 === 0 || i % 4 === 2 ? -1 : 1;
    const sy = i % 4 < 2 ? -1 : 1;
    return { dx: sx * (dxBase + glyph[pos]), dy: sy * (dyBase + glyph[pos + 1]), next: pos + 2 };
  }

  if (flag < 124) {
    // xbits 12, ybits 12: three bytes, X in the high 12 bits
    if (pos + 3 > end) fail("glyph stream out of range");
    const i = flag - 120;
    const sx = i % 4 === 0 || i % 4 === 2 ? -1 : 1;
    const sy = i % 4 < 2 ? -1 : 1;
    const x = (glyph[pos] << 4) | (glyph[pos + 1] >> 4);
    const y = ((glyph[pos + 1] & 0x0f) << 8) | glyph[pos + 2];
    return { dx: sx * x, dy: sy * y, next: pos + 3 };
  }

  // xbits 16, ybits 16: four bytes, signs from the flag pair
  if (pos + 4 > end) fail("glyph stream out of range");
  const i = flag - 124;
  const sx = i % 4 === 0 || i % 4 === 2 ? -1 : 1;
  const sy = i % 4 < 2 ? -1 : 1;
  return { dx: sx * glyph.readUInt16BE(pos), dy: sy * glyph.readUInt16BE(pos + 2), next: pos + 4 };
}

// Encode one coordinate delta in the standard TrueType point encoding.
function encodeDelta(d: number, shortBit: number, sameBit: number): { bits: number; bytes: number[] } {
  if (d === 0) return { bits: sameBit, bytes: [] };
  if (d >= -255 && d <= 255) {
    return { bits: shortBit | (d > 0 ? sameBit : 0), bytes: [Math.abs(d)] };
  }

  return { bits: 0, bytes: [(d >> 8) & 0xff, d & 0xff] };
}

interface GlyfReconstruction {
  glyf: Buffer;
  loca: Buffer;
  xMins: Int16Array;
  numGlyphs: number;
  indexFormat: number;
}

// Working-set admission (HIS v19 parser finding). Every Buffer this module
// allocates is admitted HERE, BEFORE the allocation, against one shared
// budget that already includes the decompressed stream the caller holds.
// Peak live bytes inside this module = decompressed stream + admitted
// buffers, so the bound is enforced at the allocation sites, not
// estimated after retention. This bounds the RECONSTRUCTION only: the
// consumer still serves the original WOFF2 bytes (the reconstructed sfnt
// is a validation oracle and is discarded), and no claim is made here that
// the browser's own sanitizer memory is bounded by this number.
class WorkingSet {
  private used: number;

  constructor(
    private readonly cap: number,
    baseline: number,
  ) {
    this.used = baseline;
    if (this.used > this.cap) fail("working set exceeds the reconstruction bound");
  }

  admit(bytes: number): void {
    if (!Number.isFinite(bytes) || bytes < 0 || this.used + bytes > this.cap) {
      fail("working set exceeds the reconstruction bound");
    }

    this.used += bytes;
  }

  release(bytes: number): void {
    this.used = Math.max(0, this.used - bytes);
  }
}

// Inverse glyf transform (WOFF2 sec. 5.1) + derived loca (sec. 5.3).
// Two passes over the same decoder: pass 1 (sizing) allocates nothing
// proportional to glyph data - it computes exact record lengths and the
// total glyf length, refusing BEFORE any output allocation when the cap or
// working set would be exceeded. Pass 2 admits and allocates the single
// glyf buffer once and writes each record directly into it (no per-record
// arrays, no concat duplicate).
function reconstructGlyf(
  src: Buffer,
  origLocaLength: number,
  maxExpandedBytes: number,
  ws: WorkingSet,
): GlyfReconstruction {
  if (src.length < 36) fail("transformed glyf header too short");
  const optionFlags = src.readUInt16BE(2);
  if (optionFlags & ~1) fail("glyf optionFlags reserved bits set");
  const numGlyphs = src.readUInt16BE(4);
  const indexFormat = src.readUInt16BE(6);
  if (indexFormat !== 0 && indexFormat !== 1) fail("loca indexFormat invalid");
  const expectedLoca = (numGlyphs + 1) * (indexFormat === 0 ? 2 : 4);
  if (origLocaLength !== expectedLoca) fail("transformed loca length does not match glyph count");
  const nContourStreamSize = src.readUInt32BE(8);
  const nPointsStreamSize = src.readUInt32BE(12);
  const flagStreamSize = src.readUInt32BE(16);
  const glyphStreamSize = src.readUInt32BE(20);
  const compositeStreamSize = src.readUInt32BE(24);
  const bboxStreamSize = src.readUInt32BE(28);
  const instructionStreamSize = src.readUInt32BE(32);
  const bboxBitmapLen = 4 * Math.floor((numGlyphs + 31) / 32);
  if (bboxStreamSize < bboxBitmapLen) fail("bbox stream too short");
  // overlapSimpleBitmap: ceil(numGlyphs/8) bytes (separate from bbox bitmap).
  const overlapBitmapLen = optionFlags & 1 ? (numGlyphs + 7) >> 3 : 0;
  const streamsEnd =
    36 +
    nContourStreamSize +
    nPointsStreamSize +
    flagStreamSize +
    glyphStreamSize +
    compositeStreamSize +
    bboxStreamSize +
    instructionStreamSize +
    overlapBitmapLen;
  // Exact total boundary: declared substreams (+ overlap bitmap) must fill
  // the transformed table; trailing bytes are rejected.
  if (streamsEnd !== src.length) fail("transformed glyf stream bounds invalid");
  // Spec: nContour stream has exactly one Int16 per glyph.
  if (nContourStreamSize < numGlyphs * 2) fail("nContour stream too short");

  const nContourEnd = 36 + nContourStreamSize;
  const nPointsEnd = nContourEnd + nPointsStreamSize;
  const flagEnd = nPointsEnd + flagStreamSize;
  const glyphEnd = flagEnd + glyphStreamSize;
  const compositeEnd = glyphEnd + compositeStreamSize;
  const bboxEnd = compositeEnd + bboxStreamSize;
  const instructionEnd = bboxEnd + instructionStreamSize;
  const overlapPos = instructionEnd;

  const bboxBit = (g: number): boolean => (src[compositeEnd + (g >> 3)] & (0x80 >> (g & 7))) !== 0;
  const overlapBit = (g: number): boolean =>
    overlapBitmapLen !== 0 && (src[overlapPos + (g >> 3)] & (0x80 >> (g & 7))) !== 0;

  // xMins (Int16 * numGlyphs) and offsets (Float64 * (numGlyphs+1)) are
  // bounded by numGlyphs <= 65535 (UInt16) and admitted up front.
  ws.admit(numGlyphs * 2 + (numGlyphs + 1) * 8);
  const xMins = new Int16Array(numGlyphs);
  const offsets = new Float64Array(numGlyphs + 1);

  const deltaLen = (d: number): number => (d === 0 ? 0 : d >= -255 && d <= 255 ? 1 : 2);

  // One decoder, two modes. out === null: size only. out !== null: write.
  const run = (out: Buffer | null): number => {
    let nContourPos = 36;
    let nPointsPos = nContourEnd;
    let flagPos = nPointsEnd;
    let glyphPos = flagEnd;
    let compositePos = glyphEnd;
    let bboxDataPos = compositeEnd + bboxBitmapLen;
    let instructionPos = bboxEnd;
    let glyfLen = 0;

    for (let g = 0; g < numGlyphs; g++) {
      if (out === null) offsets[g] = glyfLen;
      else if (offsets[g] !== glyfLen) fail("glyf reconstruction pass mismatch");
      const nContour = src.readInt16BE(nContourPos);
      nContourPos += 2;

      if (nContour === 0) {
        if (bboxBit(g)) fail("empty glyph must not have an explicit bbox");
        if (out === null) xMins[g] = 0;
        continue;
      }

      let recLen: number;
      if (nContour > 0) {
        // Simple glyph. Point counts are checked against the flag stream
        // remainder BEFORE anything proportional to them is touched.
        let totalPoints = 0;
        const nPointsStart = nPointsPos;
        for (let c = 0; c < nContour; c++) {
          const r = read255UInt16(src, nPointsPos, nPointsEnd);
          nPointsPos = r.next;
          if (r.value === 0 || totalPoints + r.value > MAX_POINTS_PER_GLYPH) fail("glyph point count invalid");
          totalPoints += r.value;
        }

        if (flagPos + totalPoints > flagEnd) fail("flag stream too short");
        let x = 0,
          y = 0,
          xMin = 0,
          yMin = 0,
          xMax = 0,
          yMax = 0;
        let xyBytes = 0;
        const flagsAt = flagPos;
        const glyphAt = glyphPos;
        for (let pIdx = 0; pIdx < totalPoints; pIdx++) {
          const f = src[flagPos + pIdx];
          const dec = decodePoint(f & 0x7f, src, glyphPos, glyphEnd);
          glyphPos = dec.next;
          x += dec.dx;
          y += dec.dy;
          if (x < -32768 || x > 32767 || y < -32768 || y > 32767) fail("glyph coordinate out of range");
          if (pIdx === 0) {
            xMin = xMax = x;
            yMin = yMax = y;
          } else {
            if (x < xMin) xMin = x;
            if (x > xMax) xMax = x;
            if (y < yMin) yMin = y;
            if (y > yMax) yMax = y;
          }

          xyBytes += deltaLen(dec.dx) + deltaLen(dec.dy);
        }

        flagPos += totalPoints;
        const ilen = read255UInt16(src, glyphPos, glyphEnd);
        glyphPos = ilen.next;
        if (instructionPos + ilen.value > instructionEnd) fail("instruction stream too short");
        const instrAt = instructionPos;
        instructionPos += ilen.value;
        let bx = xMin,
          by = yMin,
          bx2 = xMax,
          by2 = yMax;
        if (bboxBit(g)) {
          if (bboxDataPos + 8 > bboxEnd) fail("bbox stream too short");
          bx = src.readInt16BE(bboxDataPos);
          by = src.readInt16BE(bboxDataPos + 2);
          bx2 = src.readInt16BE(bboxDataPos + 4);
          by2 = src.readInt16BE(bboxDataPos + 6);
          bboxDataPos += 8;
        }

        if (out === null) xMins[g] = bx;
        const hdr = 10 + nContour * 2 + 2;
        recLen = hdr + ilen.value + totalPoints + xyBytes;
        if (out !== null) {
          const base = glyfLen;
          if (base + recLen > out.length) fail("glyf reconstruction pass mismatch");
          out.writeInt16BE(nContour, base);
          out.writeInt16BE(bx, base + 2);
          out.writeInt16BE(by, base + 4);
          out.writeInt16BE(bx2, base + 6);
          out.writeInt16BE(by2, base + 8);
          let acc = -1;
          let pp = nPointsStart;
          for (let c = 0; c < nContour; c++) {
            const r = read255UInt16(src, pp, nPointsEnd);
            pp = r.next;
            acc += r.value;
            out.writeUInt16BE(acc, base + 10 + c * 2);
          }

          out.writeUInt16BE(ilen.value, base + 10 + nContour * 2);
          src.copy(out, base + hdr, instrAt, instrAt + ilen.value);
          // flags | x bytes | y bytes, streamed straight into the record.
          const flagsOut = base + hdr + ilen.value;
          let xo = flagsOut + totalPoints;
          let gp = glyphAt;
          // Pre-compute y section start = flagsOut + totalPoints + xBytes.
          let xBytesTotal = 0;
          {
            let gp2 = glyphAt;
            for (let pIdx = 0; pIdx < totalPoints; pIdx++) {
              const dec = decodePoint(src[flagsAt + pIdx] & 0x7f, src, gp2, glyphEnd);
              gp2 = dec.next;
              xBytesTotal += deltaLen(dec.dx);
            }
          }
          let yo = xo + xBytesTotal;
          for (let pIdx = 0; pIdx < totalPoints; pIdx++) {
            const f = src[flagsAt + pIdx];
            const dec = decodePoint(f & 0x7f, src, gp, glyphEnd);
            gp = dec.next;
            const xe = encodeDelta(dec.dx, 0x02, 0x10);
            const ye = encodeDelta(dec.dy, 0x04, 0x20);
            let fb = ((f & 0x80) === 0 ? 0x01 : 0) | xe.bits | ye.bits;
            if (pIdx === 0 && overlapBit(g)) fb |= 0x40;
            out[flagsOut + pIdx] = fb;
            for (const b of xe.bytes) out[xo++] = b;
            for (const b of ye.bytes) out[yo++] = b;
          }

          if (xo !== flagsOut + totalPoints + xBytesTotal || yo !== base + recLen) {
            fail("glyf reconstruction pass mismatch");
          }
        }
      } else if (nContour === -1) {
        if (!bboxBit(g)) fail("composite glyph must have an explicit bbox");
        if (bboxDataPos + 8 > bboxEnd) fail("bbox stream too short");
        const bx = src.readInt16BE(bboxDataPos);
        const by = src.readInt16BE(bboxDataPos + 2);
        const bx2 = src.readInt16BE(bboxDataPos + 4);
        const by2 = src.readInt16BE(bboxDataPos + 6);
        bboxDataPos += 8;
        if (out === null) xMins[g] = bx;
        const compAt = compositePos;
        let haveInstructions = false;
        let components = 0;
        for (;;) {
          if (++components > MAX_COMPONENTS_PER_GLYPH) fail("composite glyph component count over limit");
          if (compositePos + 4 > compositeEnd) fail("composite stream too short");
          const flags = src.readUInt16BE(compositePos);
          compositePos += 4;
          let argBytes = flags & 0x0001 ? 4 : 2;
          if (flags & 0x0008) argBytes += 2;
          else if (flags & 0x0040) argBytes += 4;
          else if (flags & 0x0080) argBytes += 8;
          if (compositePos + argBytes > compositeEnd) fail("composite stream too short");
          compositePos += argBytes;
          if (flags & 0x0100) haveInstructions = true;
          if (!(flags & 0x0020)) break;
        }

        const compLen = compositePos - compAt;
        let ilenValue = 0;
        let instrAt = instructionPos;
        if (haveInstructions) {
          const ilen = read255UInt16(src, glyphPos, glyphEnd);
          glyphPos = ilen.next;
          ilenValue = ilen.value;
          if (instructionPos + ilenValue > instructionEnd) fail("instruction stream too short");
          instrAt = instructionPos;
          instructionPos += ilenValue;
        }

        recLen = 10 + compLen + (haveInstructions ? 2 + ilenValue : 0);
        if (out !== null) {
          const base = glyfLen;
          if (base + recLen > out.length) fail("glyf reconstruction pass mismatch");
          out.writeInt16BE(-1, base);
          out.writeInt16BE(bx, base + 2);
          out.writeInt16BE(by, base + 4);
          out.writeInt16BE(bx2, base + 6);
          out.writeInt16BE(by2, base + 8);
          src.copy(out, base + 10, compAt, compAt + compLen);
          if (haveInstructions) {
            out.writeUInt16BE(ilenValue, base + 10 + compLen);
            src.copy(out, base + 12 + compLen, instrAt, instrAt + ilenValue);
          }
        }
      } else {
        fail("nContour value invalid");
      }

      glyfLen += recLen;
      glyfLen = (glyfLen + 3) & ~3;
      // Sizing pass: refuse BEFORE any glyf allocation. Writing pass
      // never grows past what sizing admitted.
      if (out === null && glyfLen > maxExpandedBytes) fail("reconstructed glyf exceeds the expansion cap");
    }

    if (out === null) offsets[numGlyphs] = glyfLen;

    if (
      nContourPos !== nContourEnd ||
      nPointsPos !== nPointsEnd ||
      flagPos !== flagEnd ||
      glyphPos !== glyphEnd ||
      compositePos !== compositeEnd ||
      bboxDataPos !== bboxEnd ||
      instructionPos !== instructionEnd
    ) {
      fail("transformed glyf streams not consumed exactly");
    }

    return glyfLen;
  };

  const glyfLen = run(null);
  // Derived loca: short format needs glyf <= 0x1fffe. Refuse before alloc.
  if (indexFormat === 0 && glyfLen > 0x1fffe) fail("glyf too large for short loca");
  ws.admit(glyfLen + expectedLoca);
  const glyf = Buffer.alloc(glyfLen); // zero-filled: alignment padding stays 0
  if (run(glyf) !== glyfLen) fail("glyf reconstruction length mismatch");

  const loca = Buffer.alloc(expectedLoca);
  if (indexFormat === 0) {
    for (let i = 0; i <= numGlyphs; i++) loca.writeUInt16BE(offsets[i] >> 1, i * 2);
  } else {
    for (let i = 0; i <= numGlyphs; i++) loca.writeUInt32BE(offsets[i], i * 4);
  }

  ws.release((numGlyphs + 1) * 8); // offsets table freed; xMins is returned
  return { glyf, loca, xMins, numGlyphs, indexFormat };
}

// xMins for a NULL-transformed glyf (the hmtx inverse transform needs
// them): walk loca and read each glyph record's xMin (offset +2). Empty
// glyphs (loca[i] == loca[i+1]) contribute 0 per the transform contract.
function xMinsFromRawGlyf(
  glyf: Buffer,
  loca: Buffer,
  numGlyphs: number,
  indexFormat: number,
  ws: WorkingSet,
): Int16Array {
  ws.admit(numGlyphs * 2); // scratch admitted before allocation
  const xMins = new Int16Array(numGlyphs);
  const off = (i: number): number => (indexFormat === 0 ? loca.readUInt16BE(i * 2) * 2 : loca.readUInt32BE(i * 4));
  for (let g = 0; g < numGlyphs; g++) {
    const a = off(g);
    const b = off(g + 1);
    if (b < a || b > glyf.length) fail("loca offsets invalid");
    xMins[g] = b > a ? glyf.readInt16BE(a + 2) : 0;
  }

  return xMins;
}

// Inverse hmtx transform (WOFF2 sec. 5.4).
function reconstructHmtx(
  src: Buffer,
  xMins: Int16Array,
  numGlyphs: number,
  numberOfHMetrics: number,
  ws: WorkingSet,
): Buffer {
  if (numberOfHMetrics < 1 || numberOfHMetrics > numGlyphs) fail("numberOfHMetrics invalid");
  if (src.length < 1) fail("transformed hmtx too short");
  const flags = src[0];
  if ((flags & 0xfc) !== 0) fail("hmtx flags reserved bits set");
  if ((flags & 0x03) === 0) fail("hmtx flags empty");
  let pos = 1;
  if (pos + numberOfHMetrics * 2 > src.length) fail("transformed hmtx too short");
  // Output (and the small lsb/mono scratch arrays) admitted before allocation.
  ws.admit(
    numberOfHMetrics * 4 +
      (numGlyphs - numberOfHMetrics) * 2 +
      numberOfHMetrics * 2 +
      (numGlyphs - numberOfHMetrics) * 2,
  );
  const advances = src.subarray(pos, pos + numberOfHMetrics * 2);
  pos += numberOfHMetrics * 2;
  const lsbs = new Int16Array(numberOfHMetrics);
  if (flags & 0x01) {
    for (let i = 0; i < numberOfHMetrics; i++) lsbs[i] = xMins[i];
  } else {
    if (pos + numberOfHMetrics * 2 > src.length) fail("transformed hmtx too short");
    for (let i = 0; i < numberOfHMetrics; i++) lsbs[i] = src.readInt16BE(pos + i * 2);
    pos += numberOfHMetrics * 2;
  }

  const monoCount = numGlyphs - numberOfHMetrics;
  const mono = new Int16Array(monoCount);
  if (flags & 0x02) {
    for (let i = 0; i < monoCount; i++) mono[i] = xMins[numberOfHMetrics + i];
  } else {
    if (pos + monoCount * 2 > src.length) fail("transformed hmtx too short");
    for (let i = 0; i < monoCount; i++) mono[i] = src.readInt16BE(pos + i * 2);
    pos += monoCount * 2;
  }

  if (pos !== src.length) fail("transformed hmtx has trailing bytes");
  const out = Buffer.alloc(numberOfHMetrics * 4 + monoCount * 2);
  for (let i = 0; i < numberOfHMetrics; i++) {
    advances.copy(out, i * 4, i * 2, i * 2 + 2);
    out.writeInt16BE(lsbs[i], i * 4 + 2);
  }

  for (let i = 0; i < monoCount; i++) out.writeInt16BE(mono[i], numberOfHMetrics * 4 + i * 2);
  return out;
}

function tableChecksum(data: Buffer): number {
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) {
    let v = 0;
    for (let j = 0; j < 4; j++) v = (v << 8) | (i + j < data.length ? data[i + j] : 0);
    sum = (sum + (v >>> 0)) >>> 0;
  }

  return sum >>> 0;
}

export interface ReconstructedSfnt {
  sfnt: Buffer;
  expandedBytes: number;
  numGlyphs: number;
}

/** Reconstruct the full sfnt from the decompressed WOFF2 stream and its
 *  parsed directory. Every table is produced (inverse-transformed or
 *  passthrough), checksums recomputed, and the head adjustment fixed up. */
export function reconstructWoff2Sfnt(
  decompressed: Buffer,
  tables: Woff2TableEntry[],
  flavor: number,
  maxExpandedBytes: number,
  maxWorkingSetBytes: number = decompressed.length + 2 * maxExpandedBytes,
): ReconstructedSfnt {
  // Budget starts at the decompressed stream the caller already holds.
  const ws = new WorkingSet(maxWorkingSetBytes, decompressed.length);
  const byTag = new Map<string, Woff2TableEntry>();
  for (const t of tables) {
    if (byTag.has(t.tag)) fail("duplicate table tag in directory");
    byTag.set(t.tag, t);
  }

  const slice = (t: Woff2TableEntry): Buffer => {
    if (t.streamOffset + t.storedLength > decompressed.length) fail("table stored range invalid");
    return decompressed.subarray(t.streamOffset, t.streamOffset + t.storedLength);
  };

  const glyfEntry = byTag.get("glyf");
  const locaEntry = byTag.get("loca");
  if (glyfEntry?.transformed || locaEntry?.transformed) {
    // Spec 5.3: glyf and loca are transformed together or not at all, and a
    // transformed loca stores NOTHING (transformLength MUST be 0).
    if (!glyfEntry?.transformed || !locaEntry?.transformed) fail("glyf/loca transform mismatch");
    if (locaEntry.storedLength !== 0) fail("transformed loca must have zero transformLength");
  }

  // Structural prerequisites (never transformed: maxp/hhea/head).
  const maxpEntry = byTag.get("maxp");
  const headEntry = byTag.get("head");
  let numGlyphs = 0;
  let indexFormat = 0;
  if (maxpEntry) {
    const maxp = slice(maxpEntry);
    if (maxp.length < 6) fail("maxp too short");
    numGlyphs = maxp.readUInt16BE(4);
  }

  if (headEntry) {
    const head = slice(headEntry);
    if (head.length < 54) fail("head too short");
    indexFormat = head.readInt16BE(50);
    if (indexFormat !== 0 && indexFormat !== 1) fail("head.indexToLocFormat invalid");
  }

  const outTables = new Map<string, Buffer>();
  let xMins: Int16Array | null = null;
  let glyphCount = numGlyphs;

  if (glyfEntry) {
    if (glyfEntry.transformed) {
      const rec = reconstructGlyf(slice(glyfEntry), locaEntry?.origLength ?? -1, maxExpandedBytes, ws);
      if (numGlyphs !== 0 && rec.numGlyphs !== numGlyphs) fail("glyf/maxp glyph count mismatch");
      if (headEntry && rec.indexFormat !== indexFormat) fail("glyf/head loca format mismatch");
      outTables.set("glyf", rec.glyf);
      if (locaEntry) outTables.set("loca", rec.loca);
      xMins = rec.xMins;
      glyphCount = rec.numGlyphs;
    } else {
      const glyf = slice(glyfEntry);
      outTables.set("glyf", glyf);
      if (locaEntry) {
        const loca = slice(locaEntry);
        outTables.set("loca", loca);
        if (glyphCount === 0) {
          glyphCount = Math.floor(loca.length / (indexFormat === 0 ? 2 : 4)) - 1;
        }

        if (glyphCount > 0 && loca.length !== (glyphCount + 1) * (indexFormat === 0 ? 2 : 4)) {
          fail("loca length does not match glyph count");
        }

        xMins = xMinsFromRawGlyf(glyf, loca, glyphCount, indexFormat, ws);
      }
    }
  }

  const hmtxEntry = byTag.get("hmtx");
  if (hmtxEntry?.transformed) {
    // Spec 5.4: the hmtx transform requires a TrueType-flavored font (glyf
    // present) whose per-glyph xMin values it eliminates.
    const hheaEntry = byTag.get("hhea");
    if (!xMins || !hheaEntry) fail("transformed hmtx requires glyf and hhea");
    const hhea = slice(hheaEntry);
    if (hhea.length < 36) fail("hhea too short");
    const numberOfHMetrics = hhea.readUInt16BE(34);
    outTables.set("hmtx", reconstructHmtx(slice(hmtxEntry), xMins, glyphCount, numberOfHMetrics, ws));
  }

  // Assemble the sfnt: directory sorted by tag ascending (OFF binary-search
  // order), tables 4-byte aligned, checksums recomputed.
  const entries: Array<{ tag: string; data: Buffer }> = [];
  for (const t of tables) {
    const existing = outTables.get(t.tag);
    if (existing) {
      entries.push({ tag: t.tag, data: existing });
      continue;
    }

    if (t.transformed) fail(`unsupported transformed table: ${t.tag}`); // only glyf/loca/hmtx transforms exist
    entries.push({ tag: t.tag, data: slice(t) });
  }

  entries.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  const numTables = entries.length;
  const maxPow2 = 1 << Math.floor(Math.log2(Math.max(1, numTables)));
  const searchRange = maxPow2 * 16;
  const entrySelector = Math.floor(Math.log2(Math.max(1, numTables)));
  const rangeShift = numTables * 16 - searchRange;
  const headerLen = 12 + numTables * 16;

  let total = headerLen;
  for (const e of entries) total += (e.data.length + 3) & ~3;
  if (total > maxExpandedBytes) fail("reconstructed font exceeds the expansion cap");

  // Final sfnt: admitted against the shared working set (glyf/loca/hmtx
  // are still live while it is filled) BEFORE allocation.
  ws.admit(total);
  const sfnt = Buffer.alloc(total);
  sfnt.writeUInt32BE(flavor >>> 0, 0);
  sfnt.writeUInt16BE(numTables, 4);
  sfnt.writeUInt16BE(searchRange, 6);
  sfnt.writeUInt16BE(entrySelector, 8);
  sfnt.writeUInt16BE(rangeShift, 10);

  // head.checkSumAdjustment must be zero while checksumming.
  const headOut = entries.find((e) => e.tag === "head");
  if (headOut && headOut.data.length >= 12) headOut.data.writeUInt32BE(0, 8);

  let offset = headerLen;
  let dirPos = 12;
  let headDataOffset = -1;
  for (const e of entries) {
    sfnt.write(e.tag, dirPos, 4, "latin1");
    sfnt.writeUInt32BE(tableChecksum(e.data), dirPos + 4);
    sfnt.writeUInt32BE(offset, dirPos + 8);
    sfnt.writeUInt32BE(e.data.length, dirPos + 12);
    dirPos += 16;
    e.data.copy(sfnt, offset);
    if (e.tag === "head") headDataOffset = offset;
    offset += (e.data.length + 3) & ~3; // padding stays zero (Buffer.alloc)
  }

  // Whole-font checksum fixup: adjustment = 0xB1B0AFBA - sum(font).
  if (headDataOffset >= 0) {
    const fontSum = tableChecksum(sfnt);
    const adjustment = (0xb1b0afba - fontSum) >>> 0;
    sfnt.writeUInt32BE(adjustment, headDataOffset + 8);
  }

  return { sfnt, expandedBytes: sfnt.length, numGlyphs: glyphCount };
}
