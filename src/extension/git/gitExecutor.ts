import { spawn } from 'node:child_process';

export interface GitLogger {
  appendLine(line: string): void;
}

export interface GitBinaryConfig {
  path: string;
  env?: NodeJS.ProcessEnv;
}

export interface GitExecOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  allowNonZeroExit?: boolean;
  stdin?: string;
  noOptionalLocks?: boolean;
}

export interface GitExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export class GitCommandError extends Error {
  constructor(
    message: string,
    public readonly args: string[],
    public readonly stdout: string,
    public readonly stderr: string,
    public readonly exitCode: number,
  ) {
    super(message);
    this.name = 'GitCommandError';
  }
}

export class GitExecutor {
  constructor(
    private readonly resolveBinary: () => Promise<GitBinaryConfig> | GitBinaryConfig = () => ({
      path: 'git',
    }),
    private readonly logger?: GitLogger,
  ) {}

  async exec(args: string[], options: GitExecOptions): Promise<GitExecResult> {
    const bin = await this.resolveBinary();
    const lockArgs = options.noOptionalLocks ? ['--no-optional-locks'] : [];
    const fullArgs = [...lockArgs, '-c', 'core.quotepath=false', ...args];
    this.logger?.appendLine(`[${options.cwd}] $ git ${args.join(' ')}`);

    return new Promise<GitExecResult>((resolve, reject) => {
      const child = spawn(bin.path, fullArgs, {
        cwd: options.cwd,
        env: {
          ...process.env,
          ...bin.env,
          GIT_TERMINAL_PROMPT: '0',
          ...options.env,
        },
        windowsHide: true,
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];

      child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

      child.on('error', (err) => {
        this.logger?.appendLine(`[error] ${err.message}`);
        reject(err);
      });

      child.on('close', (code) => {
        const exitCode = code ?? 1;
        const stdout = Buffer.concat(stdoutChunks).toString('utf8');
        const stderr = Buffer.concat(stderrChunks).toString('utf8');

        if (stderr.trim()) {
          this.logger?.appendLine(`[stderr] ${stderr.trim()}`);
        }

        if (exitCode !== 0 && !options.allowNonZeroExit) {
          const detail = stderr.trim() || stdout.trim() || `git exited with code ${exitCode}`;
          reject(new GitCommandError(detail, args, stdout, stderr, exitCode));
          return;
        }

        resolve({ stdout, stderr, exitCode });
      });

      if (options.stdin !== undefined) {
        child.stdin.write(options.stdin);
      }
      child.stdin.end();
    });
  }
}
