export async function renderMermaid(diagrams: HTMLElement[]): Promise<void> {
  if (!diagrams.length) return
  const sources = diagrams.map((diagram) => diagram.textContent ?? '')
  try {
    const { default: mermaid } = await import('mermaid')
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      themeVariables: {
        background: 'transparent',
        primaryColor: '#172228',
        primaryTextColor: '#e4e9ec',
        primaryBorderColor: '#3a4951',
        secondaryColor: '#121b20',
        tertiaryColor: '#0d1519',
        lineColor: '#718087'
      }
    })
    await mermaid.run({ nodes: diagrams })
  } catch {
    diagrams.forEach((diagram, index) => {
      diagram.textContent = sources[index]
      diagram.classList.add('mermaid-error')
    })
  }
}
