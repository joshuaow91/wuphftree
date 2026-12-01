import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readImageDataUrl, readPreviewDataUrl } from '../electron/main/settings/imageDataUrl.ts'

test('reads a supported local image without a separate approval step', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wuphftree-image-'))
  try {
    const path = join(dir, 'preview.webp')
    await writeFile(path, Buffer.from('RIFFsizeWEBP'))
    assert.equal(await readImageDataUrl(path), 'data:image/webp;base64,UklGRnNpemVXRUJQ')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('rejects non-image local files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wuphftree-image-'))
  try {
    const path = join(dir, 'notes.txt')
    await writeFile(path, 'private text')
    assert.equal(await readImageDataUrl(path), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('rejects text renamed with an image extension', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wuphftree-image-'))
  try {
    const path = join(dir, 'not-an-image.webp')
    await writeFile(path, 'private text')
    assert.equal(await readImageDataUrl(path), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('reads a PDF for a rich review preview', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wuphftree-preview-'))
  try {
    const path = join(dir, 'change.pdf')
    await writeFile(path, '%PDF-1.7\npreview')
    assert.equal(
      await readPreviewDataUrl(path),
      'data:application/pdf;base64,JVBERi0xLjcKcHJldmlldw=='
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
