import { describe, it, expect } from 'vitest'
import { sanitizarHtml } from '../sanitizeHtml'

describe('sanitizarHtml', () => {
  it('conserva el formato del editor (párrafos, negrita, cursiva, enlaces)', () => {
    const html = '<p>Hola <strong>mundo</strong> y <em>fe</em> <a href="https://example.com">enlace</a></p>'
    const limpio = sanitizarHtml(html)
    expect(limpio).toContain('<strong>mundo</strong>')
    expect(limpio).toContain('<em>fe</em>')
    expect(limpio).toContain('href="https://example.com"')
  })

  it('elimina scripts y manejadores de evento', () => {
    const html = '<p>Texto</p><script>alert(1)</script><img src="x" onerror="alert(2)">'
    const limpio = sanitizarHtml(html)
    expect(limpio).not.toContain('<script')
    expect(limpio).not.toContain('onerror')
    expect(limpio).toContain('Texto')
  })

  it('neutraliza enlaces javascript:', () => {
    const limpio = sanitizarHtml('<a href="javascript:alert(1)">click</a>')
    expect(limpio).not.toContain('javascript:')
  })

  it('devuelve vacío para null/undefined/vacío', () => {
    expect(sanitizarHtml(null)).toBe('')
    expect(sanitizarHtml(undefined)).toBe('')
    expect(sanitizarHtml('')).toBe('')
  })
})
