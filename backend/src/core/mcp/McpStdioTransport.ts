/**
 * STDIO 传输（D5-07 阶段二）：按 MCP stdio 规范用换行分隔的 JSON-RPC 与子进程通信。
 *
 * 安全约束（子进程白名单 / 命令注入）：
 * - 仅允许执行 MCP_STDIO_ALLOWED_COMMANDS 白名单（逗号分隔，精确匹配）内的命令；未配置时 fail-closed；
 * - 始终 spawn(command, args, { shell: false })，参数以数组传递，不经过 shell 拼接；
 * - 子进程只继承最小环境变量集合（PATH/SystemRoot/TEMP/HOME 等），不继承平台密钥等 process.env；
 * - stdout 有上限，stderr 仅保留尾部用于错误提示且不写日志；不主动记录子进程输出。
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import {
  McpClientError,
  type JsonRpcMessage,
  type JsonRpcRequest,
  type McpNotificationHandler,
  type McpTransport,
  type McpTransportCloseOptions,
  type McpTransportKind,
  type McpTransportRequestOptions,
  type RawHttpResult,
} from './McpTransportTypes';

export const MCP_STDIO_ALLOWED_COMMANDS_ENV = 'MCP_STDIO_ALLOWED_COMMANDS';
const MAX_STDIO_ARGS = 64;
const MAX_STDIO_ARG_LENGTH = 4096;
const MAX_STDIO_ENV_ENTRIES = 64;
const MAX_STDIO_ENV_VALUE_LENGTH = 8192;
const MAX_STDIO_OUTPUT_CHARS = 4 * 1024 * 1024;
const MAX_STDIO_STDERR_CHARS = 4096;
const STDIO_CLOSE_GRACE_MS = 500;
const STDIO_ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** 子进程可继承的最小环境变量集合：够 Node/脚本启动，不含平台密钥类变量。 */
const STDIO_INHERITED_ENV_KEYS = [
  'PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR',
  'ComSpec', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'LC_CTYPE',
];

function configError(message: string): McpClientError {
  return new McpClientError('MCP_TOOL_CONFIG_INVALID', message);
}

export function parseStdioAllowedCommands(
  value: string | undefined = process.env[MCP_STDIO_ALLOWED_COMMANDS_ENV],
): string[] {
  return String(value || '').split(',').map((item) => item.trim()).filter(Boolean);
}

function isAllowedCommand(command: string, allowed: string[]): boolean {
  const normalize = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value);
  const target = normalize(command);
  return allowed.some((entry) => normalize(entry) === target);
}

function validateCommand(command: unknown, allowed: string[]): string {
  if (typeof command !== 'string' || !command.trim()) {
    throw configError('MCP STDIO 需要 config.command（可执行文件路径）');
  }
  const trimmed = command.trim();
  if (/[\0\r\n]/.test(trimmed)) throw configError('MCP STDIO 命令包含非法字符');
  if (allowed.length === 0) {
    throw configError(`MCP STDIO 未配置允许的命令白名单（${MCP_STDIO_ALLOWED_COMMANDS_ENV}）`);
  }
  if (!isAllowedCommand(trimmed, allowed)) {
    throw configError(`MCP STDIO 命令不在白名单中：${trimmed}`);
  }
  return trimmed;
}

function normalizeArgs(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw configError('MCP STDIO config.args 必须是字符串数组');
  if (raw.length > MAX_STDIO_ARGS) throw configError(`MCP STDIO config.args 最多 ${MAX_STDIO_ARGS} 项`);
  return raw.map((item) => {
    if (typeof item !== 'string') throw configError('MCP STDIO config.args 必须是字符串数组');
    if (item.includes('\0')) throw configError('MCP STDIO config.args 不能包含 NUL 字符');
    if (item.length > MAX_STDIO_ARG_LENGTH) {
      throw configError(`MCP STDIO 单个参数不能超过 ${MAX_STDIO_ARG_LENGTH} 字符`);
    }
    return item;
  });
}

function normalizeCwd(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') throw configError('MCP STDIO config.cwd 必须是字符串');
  const cwd = raw.trim();
  if (!cwd) return undefined;
  if (cwd.includes('\0')) throw configError('MCP STDIO config.cwd 不能包含 NUL 字符');
  let stat: fs.Stats;
  try {
    stat = fs.statSync(cwd);
  } catch {
    throw configError(`MCP STDIO config.cwd 不存在：${cwd}`);
  }
  if (!stat.isDirectory()) throw configError(`MCP STDIO config.cwd 不是目录：${cwd}`);
  return cwd;
}

function normalizeEnv(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw configError('MCP STDIO config.env 必须是对象');
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_STDIO_ENV_ENTRIES) {
    throw configError(`MCP STDIO config.env 最多 ${MAX_STDIO_ENV_ENTRIES} 项`);
  }
  const env: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (!STDIO_ENV_KEY_PATTERN.test(key)) throw configError(`MCP STDIO config.env 键名无效：${key}`);
    if (typeof value !== 'string') throw configError(`MCP STDIO config.env.${key} 必须是字符串`);
    if (value.includes('\0')) throw configError(`MCP STDIO config.env.${key} 不能包含 NUL 字符`);
    if (value.length > MAX_STDIO_ENV_VALUE_LENGTH) {
      throw configError(`MCP STDIO config.env.${key} 不能超过 ${MAX_STDIO_ENV_VALUE_LENGTH} 字符`);
    }
    env[key] = value;
  }
  return env;
}

function buildChildEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of STDIO_INHERITED_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) env[key] = value;
  }
  return env;
}

export interface StdioTransportOptions {
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs: number;
  /** 允许的命令白名单；缺省读取 MCP_STDIO_ALLOWED_COMMANDS（逗号分隔，精确匹配） */
  allowedCommands?: string[];
}

interface StdioPendingEntry {
  resolve: (result: RawHttpResult) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

export class StdioTransport implements McpTransport {
  readonly kind: McpTransportKind = 'stdio';
  private readonly command: string;
  private readonly args: string[];
  private readonly cwd?: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly timeoutMs: number;
  private child: ChildProcessWithoutNullStreams | null = null;
  private stdoutBuffer = '';
  private stderrTail = '';
  private pending = new Map<string, StdioPendingEntry>();
  private notificationHandler?: McpNotificationHandler;

  constructor(options: StdioTransportOptions) {
    const allowed = options.allowedCommands ?? parseStdioAllowedCommands();
    this.command = validateCommand(options.command, allowed);
    this.args = normalizeArgs(options.args);
    this.cwd = normalizeCwd(options.cwd);
    this.env = buildChildEnv(normalizeEnv(options.env));
    this.timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : 60_000;
  }

  setNotificationHandler(handler: McpNotificationHandler): void {
    this.notificationHandler = handler;
  }

  async request(payload: JsonRpcRequest, options: McpTransportRequestOptions = {}): Promise<RawHttpResult> {
    const child = await this.ensureChild();
    const line = JSON.stringify(payload);
    if (payload.id === undefined) {
      await this.writeLine(child, line);
      return { status: 202, headers: {}, body: '', contentType: 'application/json' };
    }
    const key = String(payload.id);
    const signal = options.signal;
    if (signal?.aborted) throw new McpClientError('MCP_TRANSPORT_ERROR', 'MCP STDIO 请求已取消');

    const promise = new Promise<RawHttpResult>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      const settle = (action: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        action();
      };
      const onAbort = () => {
        if (this.pending.get(key)?.cleanup === cleanup) this.pending.delete(key);
        settle(() => reject(new McpClientError('MCP_TRANSPORT_ERROR', 'MCP STDIO 请求已取消')));
      };
      const entry: StdioPendingEntry = {
        cleanup,
        resolve: (result) => settle(() => resolve(result)),
        reject: (error) => settle(() => reject(error)),
      };
      this.pending.set(key, entry);
      const timer = setTimeout(() => {
        if (this.pending.get(key)?.cleanup === cleanup) this.pending.delete(key);
        settle(() => reject(new McpClientError('MCP_TRANSPORT_ERROR', 'MCP STDIO 请求超时')));
      }, this.timeoutMs);
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });

    try {
      await this.writeLine(child, line);
    } catch (error) {
      const entry = this.pending.get(key);
      if (entry) {
        this.pending.delete(key);
        entry.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
    return promise;
  }

  async close(_options: McpTransportCloseOptions = {}): Promise<void> {
    const child = this.child;
    this.child = null;
    this.stdoutBuffer = '';
    this.stderrTail = '';
    this.rejectAllPending(new McpClientError('MCP_TRANSPORT_ERROR', 'MCP STDIO 会话已关闭'));
    if (!child) return;
    child.removeAllListeners();
    child.stdout.removeAllListeners();
    child.stderr.removeAllListeners();
    child.stdin.removeAllListeners();
    try {
      child.stdin.end();
    } catch {
      // ignore
    }
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      child.kill();
    } catch {
      return;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, STDIO_CLOSE_GRACE_MS);
      timer.unref?.();
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private async ensureChild(): Promise<ChildProcessWithoutNullStreams> {
    if (this.child) return this.child;
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(this.command, this.args, {
        cwd: this.cwd,
        env: this.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new McpClientError('MCP_TRANSPORT_ERROR', `MCP STDIO 子进程启动失败：${message}`);
    }
    this.child = child;
    this.stdoutBuffer = '';
    this.stderrTail = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.handleStdout(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-MAX_STDIO_STDERR_CHARS);
    });
    child.stdin.on('error', (error: Error) => {
      if (this.child === child) {
        this.failChild(new McpClientError('MCP_TRANSPORT_ERROR', `MCP STDIO 输入流错误：${error.message}`));
      }
    });

    await new Promise<void>((resolve, reject) => {
      let spawned = false;
      child.once('spawn', () => {
        spawned = true;
        resolve();
      });
      child.on('error', (error: Error) => {
        if (this.child === child) {
          this.failChild(new McpClientError('MCP_TRANSPORT_ERROR', `MCP STDIO 子进程启动失败：${error.message}`));
        }
        if (!spawned) reject(new McpClientError('MCP_TRANSPORT_ERROR', `MCP STDIO 子进程启动失败：${error.message}`));
      });
      child.on('exit', (code, signal) => {
        if (this.child === child) {
          this.failChild(new McpClientError('MCP_TRANSPORT_ERROR', `MCP STDIO 子进程已退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}）`));
        }
        if (!spawned) reject(new McpClientError('MCP_TRANSPORT_ERROR', 'MCP STDIO 子进程启动失败'));
      });
    });
    return child;
  }

  private handleStdout(chunk: string): void {
    if (!this.child) return;
    this.stdoutBuffer += chunk;
    if (this.stdoutBuffer.length > MAX_STDIO_OUTPUT_CHARS) {
      const child = this.child;
      this.failChild(new McpClientError('MCP_TRANSPORT_ERROR', 'MCP STDIO 响应超过大小上限'));
      try {
        child.kill();
      } catch {
        // ignore
      }
      return;
    }
    let newlineIndex = this.stdoutBuffer.indexOf('\n');
    while (newlineIndex >= 0) {
      const line = this.stdoutBuffer.slice(0, newlineIndex).replace(/\r$/, '');
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
      if (line.trim()) this.handleLine(line);
      newlineIndex = this.stdoutBuffer.indexOf('\n');
    }
  }

  private handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // 非协议输出（部分 server 会把日志写到 stdout）：忽略，不写日志
      return;
    }
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    for (const message of messages) {
      if (!message || typeof message !== 'object') continue;
      this.handleMessage(message as JsonRpcMessage);
    }
  }

  private handleMessage(message: JsonRpcMessage): void {
    if (typeof message.method === 'string' && (message.id === undefined || message.id === null)) {
      this.notificationHandler?.(message.method, message.params);
      return;
    }
    if (message.id === undefined || message.id === null) return;
    const key = String(message.id);
    const entry = this.pending.get(key);
    if (!entry) return;
    this.pending.delete(key);
    entry.resolve({
      status: 200,
      headers: {},
      body: JSON.stringify(message),
      contentType: 'application/json',
    });
  }

  private writeLine(child: ChildProcessWithoutNullStreams, line: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (!child.stdin || child.stdin.destroyed || !child.stdin.writable) {
        reject(new McpClientError('MCP_TRANSPORT_ERROR', 'MCP STDIO 输入流不可用'));
        return;
      }
      child.stdin.write(`${line}\n`, (error) => {
        if (error) {
          reject(new McpClientError('MCP_TRANSPORT_ERROR', `MCP STDIO 写入失败：${error.message}`));
          return;
        }
        resolve();
      });
    });
  }

  private failChild(error: McpClientError): void {
    this.child = null;
    this.stdoutBuffer = '';
    this.rejectAllPending(error);
  }

  private rejectAllPending(error: Error): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) entry.reject(error);
  }
}
