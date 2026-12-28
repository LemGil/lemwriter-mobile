import DOMPurify from 'dompurify'

/**
 * Sanitiza HTML de usuario (documentos importados, paquetes compartidos,
 * contenido venido de la nube) antes de mostrarlo o guardarlo.
 *
 * El editor (Tiptap) genera un subconjunto seguro de HTML; DOMPurify
 * conserva ese formato (p, strong, em, a con href http(s), listas,
 * blockquote, headings, etc.) y elimina scripts, manejadores de evento
 * (onerror, onclick…) y URLs javascript:.
 */
export function sanitizarHtml(html: string | null | undefined): string {
  if (!html) return ''
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_ATTR: ['onerror', 'onclick', 'onload'],
  })
}
