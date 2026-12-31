import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Copy, FileCode2, X } from 'lucide-react'
import { Button } from './controls'
import './codex-review.css'

type DiffRow = {
  kind: 'context' | 'remove' | 'add'
  old?: number
  next?: number
  code: string
}
type ReviewFile = { path: string; rows: DiffRow[] }

const files: ReviewFile[] = [
  {
    path: 'src/kv_cache.py',
    rows: [
      { kind: 'context', old: 1, next: 1, code: 'from dataclasses import dataclass' },
      { kind: 'context', old: 2, next: 2, code: '' },
      { kind: 'context', old: 3, next: 3, code: '@dataclass(frozen=True)' },
      { kind: 'context', old: 4, next: 4, code: 'class ModelShape:' },
      { kind: 'context', old: 5, next: 5, code: '    layers: int' },
      { kind: 'context', old: 6, next: 6, code: '    attention_heads: int' },
      { kind: 'context', old: 7, next: 7, code: '    head_dim: int' },
      { kind: 'context', old: 8, next: 8, code: '' },
      { kind: 'remove', old: 9, code: 'def estimate_gib(shape, batch, tokens):' },
      { kind: 'remove', old: 10, code: '    values = 2 * shape.layers * batch * tokens' },
      { kind: 'remove', old: 11, code: '    values *= shape.attention_heads * shape.head_dim' },
      { kind: 'remove', old: 12, code: '    return values * 2 / 1024**3' },
      {
        kind: 'add',
        next: 9,
        code: 'def estimate_gib(shape, batch, tokens, *, kv_heads=None, dtype_bytes=2):',
      },
      { kind: 'add', next: 10, code: '    """Estimate key + value cache size in GiB."""' },
      { kind: 'add', next: 11, code: '    if min(shape.layers, batch, tokens, shape.head_dim) < 0:' },
      { kind: 'add', next: 12, code: '        raise ValueError("dimensions must be non-negative")' },
      { kind: 'add', next: 13, code: '    heads = shape.attention_heads if kv_heads is None else kv_heads' },
      { kind: 'add', next: 14, code: '    if not 0 < heads <= shape.attention_heads:' },
      { kind: 'add', next: 15, code: '        raise ValueError("kv_heads must fit the attention heads")' },
      {
        kind: 'add',
        next: 16,
        code: '    values = 2 * shape.layers * batch * tokens * heads * shape.head_dim',
      },
      { kind: 'add', next: 17, code: '    return values * dtype_bytes / 1024**3' },
      { kind: 'context', old: 13, next: 18, code: '' },
      { kind: 'add', next: 19, code: 'def estimate_mib(shape, batch, tokens, **options):' },
      { kind: 'add', next: 20, code: '    return estimate_gib(shape, batch, tokens, **options) * 1024' },
    ],
  },
  {
    path: 'tests/test_kv_cache.py',
    rows: [
      { kind: 'add', next: 1, code: 'import pytest' },
      { kind: 'add', next: 2, code: 'from src.kv_cache import ModelShape, estimate_gib' },
      { kind: 'add', next: 3, code: '' },
      { kind: 'add', next: 4, code: 'def test_uses_kv_heads_and_cache_dtype():' },
      { kind: 'add', next: 5, code: '    shape = ModelShape(layers=2, attention_heads=8, head_dim=4)' },
      { kind: 'add', next: 6, code: '    actual = estimate_gib(shape, 1, 16, kv_heads=2, dtype_bytes=1)' },
      { kind: 'add', next: 7, code: '    assert actual == pytest.approx(512 / 1024**3)' },
      { kind: 'add', next: 8, code: '' },
      { kind: 'add', next: 9, code: 'def test_rejects_too_many_kv_heads():' },
      { kind: 'add', next: 10, code: '    shape = ModelShape(layers=2, attention_heads=8, head_dim=4)' },
      { kind: 'add', next: 11, code: '    with pytest.raises(ValueError, match="kv_heads"):' },
      { kind: 'add', next: 12, code: '        estimate_gib(shape, 1, 16, kv_heads=9)' },
    ],
  },
]

export const reviewAdded = files.flatMap((file) => file.rows).filter((row) => row.kind === 'add').length
export const reviewRemoved = files.flatMap((file) => file.rows).filter((row) => row.kind === 'remove').length

function Highlight({ code }: { code: string }) {
  const tokens =
    code.match(
      /#[^\n]*|\"(?:\\.|[^\"])*\"|'(?:\\.|[^'])*'|\b(?:from|import|as|def|return|if|else|raise|with|class|None|True|False)\b|\b\d+(?:\.\d+)?\b|\b(?:pytest|ValueError|ModelShape)\b/g,
    ) ?? []
  if (!tokens.length) return <>{code || ' '}</>
  const parts: ReactNode[] = []
  let cursor = 0
  tokens.forEach((token, index) => {
    const start = code.indexOf(token, cursor)
    if (start < 0) return
    if (start > cursor) parts.push(code.slice(cursor, start))
    const kind = token.startsWith('#')
      ? 'comment'
      : /^["']/.test(token)
        ? 'string'
        : /^\d/.test(token)
          ? 'number'
          : /^(pytest|ValueError|ModelShape)$/.test(token)
            ? 'type'
            : 'keyword'
    parts.push(
      <span className={'cx-syntax-' + kind} key={index}>
        {token}
      </span>,
    )
    cursor = start + token.length
  })
  if (cursor < code.length) parts.push(code.slice(cursor))
  return <>{parts}</>
}

export function CodexReview({ close }: { close: () => void }) {
  const [active, setActive] = useState(0)
  const [folded, setFolded] = useState<number[]>([])
  const [copyStatus, feedback] = useState('')
  const [current, setCurrent] = useState<number>()
  const changeRows = useRef<(HTMLElement | null)[]>([])
  const activeFile = files[active]
  const isFolded = folded.includes(active)
  useEffect(() => {
    if (!copyStatus) return
    const timer = setTimeout(() => feedback(''), 1800)
    return () => clearTimeout(timer)
  }, [copyStatus])
  async function copySource() {
    const source = activeFile.rows
      .filter((row) => row.kind !== 'remove')
      .map((row) => row.code)
      .join('\n')
    try {
      await navigator.clipboard.writeText(source)
      feedback('已复制 ' + activeFile.path)
    } catch {
      feedback('复制失败，请检查剪贴板权限')
    }
  }
  function step(direction: -1 | 1) {
    const rows = activeFile.rows.flatMap((row, index) => (row.kind === 'context' ? [] : [index]))
    const from = current === undefined ? (direction === 1 ? -1 : 0) : rows.indexOf(current)
    const next = rows[(from + direction + rows.length) % rows.length]
    setCurrent(next)
    changeRows.current[next]?.scrollIntoView({ block: 'center', inline: 'nearest' })
  }
  return (
    <aside className="cx-review" aria-label="本地代码差异示例">
      <header className="cx-review-head">
        <div className="cx-review-title">
          <FileCode2 size={15} />
          <strong>Review</strong>
          <span className="cx-review-local">本地示例</span>
        </div>
        <div className="cx-review-actions">
          <Button aria-label="复制修改后的文件" className="cx-review-icon" onClick={copySource}>
            {copyStatus.startsWith('已复制') ? <Check size={15} /> : <Copy size={15} />}
          </Button>
          <Button
            aria-label="上一个变更"
            className="cx-review-icon"
            disabled={isFolded}
            onClick={() => step(-1)}
          >
            <ArrowUp size={15} />
          </Button>
          <Button
            aria-label="下一个变更"
            className="cx-review-icon"
            disabled={isFolded}
            onClick={() => step(1)}
          >
            <ArrowDown size={15} />
          </Button>
          <Button aria-label="关闭 Review" className="cx-review-icon" onClick={close}>
            <X size={16} />
          </Button>
        </div>
      </header>
      <div className="cx-review-summary">
        <span>未暂存</span>
        <span className="cx-review-count">{files.length}</span>
        <span className="cx-review-stat plus">+{reviewAdded}</span>
        <span className="cx-review-stat minus">−{reviewRemoved}</span>
      </div>
      <nav className="cx-review-files" aria-label="差异文件">
        {files.map((file, index) => {
          const added = file.rows.filter((row) => row.kind === 'add').length
          const removed = file.rows.filter((row) => row.kind === 'remove').length
          return (
            <Button
              key={file.path}
              className={'cx-review-file' + (index === active ? ' active' : '')}
              aria-pressed={index === active}
              onClick={() => {
                setCurrent(undefined)
                setActive(index)
              }}
            >
              <FileCode2 size={14} />
              <span>{file.path}</span>
              <i className="plus">+{added}</i>
              {removed > 0 && <i className="minus">−{removed}</i>}
            </Button>
          )
        })}
      </nav>
      <div className="cx-review-scroll" key={active}>
        <section className="cx-review-diff">
          <Button
            className="cx-review-filehead"
            aria-expanded={!isFolded}
            onClick={() =>
              setFolded((prev) => (isFolded ? prev.filter((n) => n !== active) : [...prev, active]))
            }
          >
            {isFolded ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
            <FileCode2 size={14} />
            <strong>{activeFile.path}</strong>
            <span>+{activeFile.rows.filter((row) => row.kind === 'add').length}</span>
          </Button>
          {!isFolded && (
            <div className="cx-review-lines" role="table" aria-label={activeFile.path + ' 差异'}>
              {activeFile.rows.map((row, index) => (
                <div
                  className={'cx-review-line ' + row.kind}
                  key={index}
                  aria-current={current === index || undefined}
                  ref={(node) => {
                    if (row.kind !== 'context') changeRows.current[index] = node
                  }}
                  role="row"
                >
                  <span className="cx-review-ln" role="cell">
                    {row.old ?? ''}
                  </span>
                  <span className="cx-review-ln" role="cell">
                    {row.next ?? ''}
                  </span>
                  <span className="cx-review-mark" aria-hidden="true">
                    {row.kind === 'add' ? '+' : row.kind === 'remove' ? '−' : ''}
                  </span>
                  <code role="cell">
                    <Highlight code={row.code} />
                  </code>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
      <footer className="cx-review-foot">
        <span role="status">{copyStatus || '本地 KV cache 显存估算算法示例'}</span>
        <span>Python</span>
      </footer>
    </aside>
  )
}
