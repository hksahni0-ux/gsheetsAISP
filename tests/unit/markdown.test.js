import { describe, it, expect } from 'vitest';
import { renderMarkdown } from '../../extension/lib/markdown.js';

describe('renderMarkdown', () => {
  it('escapes raw HTML', () => {
    const html = renderMarkdown('<img src=x onerror=alert(1)> <script>bad()</script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;script&gt;');
  });

  it('renders bold, italics and inline code', () => {
    expect(renderMarkdown('**b** *i* `c`')).toBe('<p><strong>b</strong> <em>i</em> <code>c</code></p>');
  });

  it('renders lists and headings', () => {
    const html = renderMarkdown('## Title\n- one\n- two\n\n1. first\n2. second');
    expect(html).toContain('<h3>Title</h3>');
    expect(html).toContain('<ul><li>one</li><li>two</li></ul>');
    expect(html).toContain('<ol><li>first</li><li>second</li></ol>');
  });

  it('renders fenced code blocks without interpreting markdown inside', () => {
    const html = renderMarkdown('```\n=SUM(A1:A3) **x**\n```');
    expect(html).toBe('<pre><code>=SUM(A1:A3) **x**</code></pre>');
  });

  it('renders pipe tables', () => {
    const html = renderMarkdown('| a | b |\n|---|---|\n| 1 | 2 |');
    expect(html).toContain('<table>');
    expect(html).toContain('<th>a</th>');
    expect(html).toContain('<td>2</td>');
  });

  it('links only http(s) urls', () => {
    expect(renderMarkdown('[ok](https://x.com)')).toContain('<a href="https://x.com" target="_blank" rel="noopener noreferrer">ok</a>');
    expect(renderMarkdown('[bad](javascript:alert(1))')).not.toContain('<a');
  });

  it('does not let quotes break out of link attributes', () => {
    expect(renderMarkdown('[x](https://a.com/"onmouseover="y)')).not.toMatch(/href="[^"]*"onmouseover/);
  });
});
