import { Copy } from 'lucide-react'

const text = (value: unknown): string => {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

const scalar = (value: unknown): string =>
  value == null ? '—' : typeof value === 'object' ? text(value) : String(value)

/** Compact, provider-neutral rendering for MCP, dynamic-tool, and App Server results. */
export function StructuredValue({ value }: { value: unknown }): JSX.Element {
  const rows = Array.isArray(value) ? value : null
  const tabular =
    rows?.length && rows.every((row) => row && typeof row === 'object' && !Array.isArray(row))
      ? rows
      : null
  const columns = tabular
    ? Array.from(
        new Set(tabular.flatMap((row) => Object.keys(row as Record<string, unknown>)))
      ).slice(0, 8)
    : []
  const object =
    !rows && value && typeof value === 'object' ? (value as Record<string, unknown>) : null

  return (
    <div className="structured-value">
      <div className="structured-value-actions">
        <button
          type="button"
          aria-label="Copy result"
          title="Copy result"
          onClick={() => void window.api.system.writeClipboard(text(value))}
        >
          <Copy size={13} />
        </button>
      </div>
      {tabular ? (
        <div className="structured-value-table-wrap">
          <table>
            <thead>
              <tr>
                {columns.map((column) => (
                  <th key={column}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tabular.map((row, index) => (
                <tr key={`${index}:${text(row).slice(0, 48)}`}>
                  {columns.map((column) => (
                    <td key={column}>{scalar((row as Record<string, unknown>)[column])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : object ? (
        <dl>
          {Object.entries(object).map(([key, entry]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{scalar(entry)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <pre>{text(value)}</pre>
      )}
    </div>
  )
}
