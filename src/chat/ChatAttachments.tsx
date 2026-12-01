import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileText } from 'lucide-react'

// Renders a user message's attachments inline: images as thumbnails (loaded as
// data URLs, since the renderer can't read file:// from the dev origin), other
// files as a labeled chip. Clicking an image opens it enlarged in a lightbox.
const IMAGE_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i

function ImageThumb({ path, onOpen }: { path: string; onOpen: (src: string) => void }) {
  const [src, setSrc] = useState<string | null>(null)
  const name = path.split('/').pop()
  useEffect(() => {
    let active = true
    void window.api.system.readFileDataUrl(path).then((d) => active && setSrc(d))
    return () => {
      active = false
    }
  }, [path])
  if (!src)
    return (
      <span className="cht-att-file">
        <FileText size={14} /> {name}
      </span>
    )
  return (
    <img className="cht-att-img" src={src} alt={name} title={name} onClick={() => onOpen(src)} />
  )
}

export function ChatAttachments({ paths }: { paths: string[] }) {
  const [lightbox, setLightbox] = useState<string | null>(null)
  return (
    <>
      <div className="cht-att">
        {paths.map((p, i) =>
          IMAGE_RE.test(p) ? (
            <ImageThumb key={i} path={p} onOpen={setLightbox} />
          ) : (
            <span key={i} className="cht-att-file" title={p}>
              <FileText size={14} /> {p.split('/').pop()}
            </span>
          )
        )}
      </div>
      {lightbox &&
        createPortal(
          <div className="cht-lightbox" onClick={() => setLightbox(null)}>
            <img src={lightbox} alt="" onClick={(e) => e.stopPropagation()} />
          </div>,
          document.body
        )}
    </>
  )
}
