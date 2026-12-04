type ShareResult = 'shared' | 'copied' | 'cancelled' | 'failed'

/**
 * Share the current detail page. Uses the native share sheet when available,
 * then falls back to copying the complete message + URL.
 */
export const usePageShare = () => {
  const copyText = async (value: string) => {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return
    }

    const textarea = document.createElement('textarea')
    textarea.value = value
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()

    const copied = document.execCommand('copy')
    textarea.remove()

    if (!copied) {
      throw new Error('Clipboard copy was rejected')
    }
  }

  const sharePage = async (title: string, details = '', prefix = ''): Promise<ShareResult> => {
    if (typeof window === 'undefined') {
      return 'failed'
    }

    const url = window.location.href
    const normalizedTitle = title.trim() || document.title || 'ページを共有'
    const message = [prefix.trim(), normalizedTitle, details.trim(), '▼詳細はこちら', url]
      .filter(Boolean)
      .join('\n\n')
    const copyValue = message

    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          // 一部の共有先は title を本文より先に表示するため、
          // 重要ラベルを含めた先頭行を共有タイトルにも設定する。
          title: [prefix.trim(), normalizedTitle].filter(Boolean).join(' '),
          text: message,
        })
        return 'shared'
      } catch (error) {
        if (
          error instanceof DOMException &&
          error.name === 'AbortError'
        ) {
          return 'cancelled'
        }
        // Fall through to clipboard for browsers where native sharing fails.
        console.warn('Native page sharing failed; falling back to copy:', error)
      }
    }

    try {
      await copyText(copyValue)
      return 'copied'
    } catch (error) {
      console.error('Failed to copy page link:', error)
      return 'failed'
    }
  }

  return { sharePage }
}
