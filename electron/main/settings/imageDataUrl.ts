import { readFile, realpath, stat } from 'fs/promises'
import { extname } from 'path'

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif'
}

export const IMAGE_EXTENSIONS = Object.keys(IMAGE_MIME).map((extension) => extension.slice(1))

const MAX_INLINE_IMAGE_BYTES = 12 * 1024 * 1024
const MAX_INLINE_PDF_BYTES = 50 * 1024 * 1024

function hasImageSignature(extension: string, bytes: Buffer): boolean {
  switch (extension) {
    case '.png':
      return bytes
        .subarray(0, 8)
        .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    case '.jpg':
    case '.jpeg':
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    case '.gif':
      return (
        bytes.subarray(0, 6).toString('ascii') === 'GIF87a' ||
        bytes.subarray(0, 6).toString('ascii') === 'GIF89a'
      )
    case '.webp':
      return (
        bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
        bytes.subarray(8, 12).toString('ascii') === 'WEBP'
      )
    case '.bmp':
      return bytes.subarray(0, 2).toString('ascii') === 'BM'
    case '.avif': {
      const brand = bytes.subarray(8, 12).toString('ascii')
      return (
        bytes.subarray(4, 8).toString('ascii') === 'ftyp' && (brand === 'avif' || brand === 'avis')
      )
    }
    case '.svg': {
      const prefix = bytes
        .subarray(0, 4096)
        .toString('utf8')
        .replace(/^\uFEFF/, '')
        .trimStart()
      return /^(?:<\?xml[^>]*>\s*)?<svg(?:\s|>)/i.test(prefix)
    }
    default:
      return false
  }
}

export async function readImageDataUrl(path: string): Promise<string | null> {
  try {
    const resolvedPath = await realpath(path)
    const mime = IMAGE_MIME[extname(resolvedPath).toLowerCase()]
    if (!mime) return null
    const s = await stat(resolvedPath)
    if (!s.isFile() || s.size > MAX_INLINE_IMAGE_BYTES) return null
    const buf = await readFile(resolvedPath)
    if (!hasImageSignature(extname(resolvedPath).toLowerCase(), buf)) return null
    return `data:${mime};base64,${buf.toString('base64')}`
  } catch {
    return null
  }
}

export async function readPreviewDataUrl(path: string): Promise<string | null> {
  if (extname(path).toLowerCase() !== '.pdf') return readImageDataUrl(path)
  try {
    const resolvedPath = await realpath(path)
    const s = await stat(resolvedPath)
    if (!s.isFile() || s.size > MAX_INLINE_PDF_BYTES) return null
    const buf = await readFile(resolvedPath)
    if (buf.subarray(0, 5).toString('ascii') !== '%PDF-') return null
    return `data:application/pdf;base64,${buf.toString('base64')}`
  } catch {
    return null
  }
}
