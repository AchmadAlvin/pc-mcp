import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { config, mode, projectRoot } from './config.js';
import { registerSysTools } from './tools/sys.js';
import { registerFsTools } from './tools/fs.js';
import { registerSearchTools } from './tools/search.js';
import { registerWriteTools } from './tools/write.js';
import { registerShellTools } from './tools/shell.js';
import { registerGitTools } from './tools/git.js';
import { ok, tool } from './result.js';

const scriptsDir = path.join(projectRoot, 'scripts');
const pdfScript = path.join(scriptsDir, 'pdf-text.ps1');
const ocrScript = path.join(scriptsDir, 'ocr.ps1');

function buildInstructions() {
  const parts = [
    `Sandbox root: ${config.root}. All fs_* paths are relative to it. Absolute paths, "..", UNC paths and symlinks that escape it are rejected. Start with fs_list(".") to see what is available.`,
    'Evidence rules (mandatory):',
    '1. Never claim an action succeeded unless the tool result says so. Quote the returned path, exit_code or sha256.',
    '2. If a tool fails, times out or is truncated, say exactly that and include the error. Never invent missing output.',
    '3. Never claim you can see images, screenshots, photos, diagrams or PDF layout. This connector receives text only. Use the PDF and OCR commands below and read their text output.',
    '4. When asked whether you can do something, call capabilities first and answer only from its list. If a tool or capability is absent, say you cannot do it.',
    '5. Read before you write: use fs_read or code_search, then fs_edit. Never guess file contents or command output.',
    '6. fs_edit fails on ambiguous matches by design. Add surrounding context instead of forcing replace_all.',
    '7. After fs_edit or fs_write, report verified, the returned sha256 (or sha256_after) and backup_id when present.',
    '8. If a result is truncated, say it is truncated. Page through large files instead of inferring the rest.',
    '9. The sandbox root contains many projects. Search a specific project folder; searching "." can be slow or time out.',
    `PDF text: shell_run { command: "pdftotext -layout -f 1 -l 5 \\"<file>\\" -" } or shell_run { command: "& \\"${pdfScript}\\" -Path \\"<file>\\" -From 1 -To 5" }. If it reports little or no text, the PDF is scanned; use OCR on rendered page images.`,
    `OCR: shell_run { command: "& \\"${ocrScript}\\" -Path \\"<image>\\"" }. Windows OCR language is en-US; Indonesian text is usually readable but punctuation can be wrong. OCR returns text, not visual understanding.`,
    `Output is capped at ${config.maxOutputChars} characters per tool result. Page long documents with -From/-To or fs_read offset/limit.`,
  ];

  if (config.writeEnabled) {
    parts.push(
      'Write tools can create, edit, move, copy and delete items inside the sandbox. Delete needs confirm=true. fs_edit keeps a backup and can be undone with fs_restore.',
    );
  } else {
    parts.push('This server is read-only: it cannot write, delete or move files.');
  }

  if (config.shellEnabled) {
    parts.push(
      'shell_run executes PowerShell with the same Windows user privileges as the server. It is NOT confined to the sandbox, so it can touch the whole PC. Use it carefully and prefer fs_* tools for file work.',
    );
  }


  return parts.join('\n');
}

export function createMcpServer() {
  const server = new McpServer(
    { name: 'pc-mcp', version: '0.4.0' },
    {
      capabilities: { tools: {} },
      instructions: buildInstructions(),
    },
  );

  registerSysTools(server);
  registerFsTools(server);
  registerSearchTools(server);
  if (config.writeEnabled) registerWriteTools(server);
  if (config.shellEnabled) registerShellTools(server);
  registerGitTools(server);

  server.registerTool(
    'capabilities',
    {
      title: 'Capability manifest',
      description:
        'Return the exact tools, limits and unsupported features of this server. Use this to answer "can you do X" instead of guessing.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    tool('capabilities', async () => {
      const tools = [
        'ping',
        'capabilities',
        'sys_info',
        'disk_usage',
        'fs_list',
        'fs_stat',
        'fs_read',
        'fs_search',
        'fs_recent',
        'code_search',
        'git_status',
        'git_diff',
        'git_log',
      ];

      if (config.writeEnabled) {
        tools.push(
          'fs_write',
          'fs_append',
          'fs_mkdir',
          'fs_move',
          'fs_copy',
          'fs_delete',
          'fs_edit',
          'fs_restore',
          'git_commit',
        );
      }
      if (config.shellEnabled) tools.push('shell_run');

      return ok(
        JSON.stringify(
          {
            mode,
            sandbox_root: config.root,
            shell_confined_to_sandbox: false,
            tools,
            limits: {
              max_output_chars: config.maxOutputChars,
              max_read_bytes: config.maxReadBytes,
              max_write_bytes: config.maxWriteBytes,
              max_list_entries: config.maxListEntries,
              shell_timeout_ms: config.shellTimeoutMs,
              rate_limit_per_minute: config.rateLimitPerMinute,
            },
            not_supported: [
              'Receiving image, screenshot or PDF bytes as MCP content; the Gemini connector forwards text blocks only.',
              'Seeing photos, diagrams, UI layout or scanned pages directly. OCR returns text, not visual understanding.',
              'Reading files blocked by the secret policy: .env, *.key, *.pem, .ssh, credentials, cookies.',
              'Accessing paths outside the sandbox root with fs_* tools. shell_run is not confined.',
              'git push or any network git operation.',
              'Clicking the Windows desktop or native apps.',
            ],
            workarounds: {
              pdf_text: `shell_run: pdftotext -layout -f <from> -l <to> "<file>" -  (or & "${pdfScript}" -Path "<file>" -From <from> -To <to>)`,
              ocr: `shell_run: & "${ocrScript}" -Path "<image>"`,
              image_vision: 'Not available through this connector. Ask the user to attach the image in the chat.',
            },
          },
          null,
          2,
        ),
      );
    }),
  );

  server.registerTool(
    'ping',
    {
      title: 'Ping',
      description: 'Health check. Returns pong plus the sandbox root and the current capability mode.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    tool('ping', async () =>
      ok(
        JSON.stringify({
          pong: true,
          time: new Date().toISOString(),
          mode,
          sandbox: config.root,
          write: config.writeEnabled,
          shell: config.shellEnabled,
        }),
      ),
    ),
  );

  return server;
}
