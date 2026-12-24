import type { McpView } from './api.ts';
import { post } from './api.ts';
import { IconCopy } from './icons.tsx';
import { useApp } from './store.tsx';

/** Ready-to-paste setup for each MCP client. Paths are quoted for spaces in Windows folders. */
export function mcpCommands(m: McpView): { id: string; name: string; note: string; text: string }[] {
  const json = JSON.stringify({ mcpServers: { pipdo: { command: m.node, args: [m.script] } } }, null, 2);
  return [
    { id: 'claude', name: 'Claude Code', note: 'Run once in a terminal. Works in every project.', text: `claude mcp add --scope user pipdo -- "${m.node}" "${m.script}"` },
    { id: 'codex', name: 'Codex', note: 'Run once in a terminal.', text: `codex mcp add pipdo -- "${m.node}" "${m.script}"` },
    { id: 'json', name: 'Other apps', note: 'For apps that take an mcpServers JSON file, such as Claude Desktop or Cursor.', text: json },
  ];
}

/** "Use Pipdo from Claude Code or Codex": the switch, what it allows, and the setup commands. */
export function McpPanel({ m, onChanged }: { m: McpView; onChanged: () => void }) {
  const { toast } = useApp();
  const set = (on: boolean) =>
    void post('/api/connections/mcp', { on }).then(
      () => {
        toast(on ? 'Claude Code and Codex can hand tasks to Pipdo now.' : 'MCP access is off.', 'ok');
        onChanged();
      },
      (e: Error) => toast(e.message, 'error'),
    );
  const copy = (name: string, text: string) =>
    void navigator.clipboard.writeText(text).then(
      () => toast(`Copied the ${name} command.`, 'ok'),
      () => toast('Could not copy. Select the text and copy it yourself.', 'error'),
    );

  return (
    <section className="section" aria-labelledby="mcp-title">
      <h2 className="section-title" id="mcp-title">
        Use Pipdo from Claude Code or Codex
      </h2>
      <p className="section-note">When one of them needs work done on the screen, it can hand the task to Pipdo over MCP. You see every move, and sensitive steps still wait for you.</p>
      <div className="panel mcp">
        <label className="paid mcp-switch">
          <button type="button" role="switch" aria-checked={m.on} aria-label="Let Claude Code and Codex use Pipdo" className="switch" onClick={() => set(!m.on)}>
            <span className="switch-knob" />
          </button>
          <span>
            <strong>Let Claude Code and Codex use Pipdo</strong>
            <span className="mcp-sub">They can start, follow, answer and stop tasks. Nothing else: not your keys, connections or settings. Pipdo must be open.</span>
          </span>
        </label>
        {m.on && (
          <ul className="mcp-cmds">
            {mcpCommands(m).map((c) => (
              <li key={c.id}>
                <div className="mcp-cmd-head">
                  <span>
                    <strong>{c.name}</strong> <span className="muted">{c.note}</span>
                  </span>
                  <button type="button" className="btn btn-sm" onClick={() => copy(c.name, c.text)}>
                    <IconCopy /> Copy
                  </button>
                </div>
                <pre className="mcp-code" tabIndex={0}>
                  {c.text}
                </pre>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
