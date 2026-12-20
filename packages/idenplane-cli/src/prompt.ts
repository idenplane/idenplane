import { createInterface, type Interface } from 'readline';

const EOF_MESSAGE = 'stdin closed unexpectedly (EOF)';

interface PipedInput {
  input: typeof process.stdin;
  reader: Interface;
  lines: AsyncIterableIterator<string>;
  closed: boolean;
}

let pipedInput: PipedInput | undefined;

async function readPipedLine(question: string, output: NodeJS.WritableStream = process.stdout): Promise<string> {
  const input = process.stdin;
  if (pipedInput?.input !== input) {
    if (input.readableEnded || input.destroyed) throw new Error(EOF_MESSAGE);
    const reader = createInterface({ input, crlfDelay: Infinity, terminal: false });
    // Keep lines already read from a chunk for subsequent prompts.
    const state: PipedInput = { input, reader, lines: reader[Symbol.asyncIterator](), closed: false };
    const onClose = () => reader.close();
    input.once('close', onClose);
    reader.once('close', () => {
      state.closed = true;
      input.removeListener('close', onClose);
    });
    pipedInput = state;
  }
  const state = pipedInput;
  output.write(question);
  if (!state.closed) state.reader.resume();
  try {
    const line = await state.lines.next();
    if (line.done) throw new Error(EOF_MESSAGE);
    return line.value;
  } finally {
    if (!state.closed) state.reader.pause();
  }
}

/**
 * Print `question` and read a line of trimmed input from stdin.
 *
 * @throws {Error} If stdin closes (EOF) before an answer is entered.
 */
export async function ask(question: string, output: NodeJS.WritableStream = process.stdout): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY) return (await readPipedLine(question, output)).trim();
  if (input.readableEnded || input.destroyed) throw new Error(EOF_MESSAGE);
  const rl = createInterface({ input, output });
  return new Promise((resolve, reject) => {
    const onClose = () => reject(new Error(EOF_MESSAGE));
    rl.once('close', onClose);

    rl.question(question, (answer) => {
      rl.removeListener('close', onClose);
      rl.close();
      resolve(answer.trim());
    });
  });
}

/**
 * Print `question` and read a password from stdin without echoing it —
 * each typed character prints as `*`, backspace erases the last `*`.
 *
 * @throws {Error} If Ctrl+C is pressed, or if stdin closes (EOF) before input is submitted.
 */
export async function askPassword(question: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return readPipedLine(question);
  if (stdin.readableEnded || stdin.destroyed) throw new Error(EOF_MESSAGE);
  process.stdout.write(question);
  return new Promise((resolve, reject) => {
    const password: string[] = [];
    const wasRaw = stdin.isRaw;
    const finish = (error?: Error) => {
      stdin.removeListener('data', onData);
      stdin.removeListener('end', onEnd);
      stdin.removeListener('close', onEnd);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      console.log();
      if (error) reject(error);
      else resolve(password.join(''));
    };
    const onEnd = () => finish(new Error(EOF_MESSAGE));
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\n' || ch === '\r') return finish();
        if (ch === '\u0003') return finish(new Error('Interrupted'));
        if (ch === '\u0004') return password.length === 0 ? onEnd() : finish();
        if (ch === '\u007F' || ch === '\b') {
          if (password.pop() !== undefined) process.stdout.write('\b \b');
        } else {
          password.push(ch);
          process.stdout.write('*');
        }
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding('utf-8');
    stdin.once('end', onEnd);
    stdin.once('close', onEnd);
    stdin.on('data', onData);
    stdin.resume();
  });
}

/** Ask a yes/no `question`, defaulting to "no" for any answer other than `y`/`yes` (case-insensitive). */
export async function confirm(question: string, output: NodeJS.WritableStream = process.stdout): Promise<boolean> {
  const answer = await ask(`${question} (y/N) `, output);
  return answer.toLowerCase() === 'y' || answer.toLowerCase() === 'yes';
}

/** Require an explicit --yes for delete commands without a terminal. */
export function confirmDelete(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) throw new Error('Cannot confirm deletion without a terminal. Please use --yes.');
  return confirm(question);
}

/**
 * Print `question` followed by a numbered list of `options`, then prompt for
 * a 1-based choice and return the selected option.
 *
 * @throws {Error} If the entered number is out of range (`1`..`options.length`).
 */
export async function select(question: string, options: string[]): Promise<string> {
  console.log(question);
  options.forEach((opt, i) => console.log(`  ${i + 1}) ${opt}`));
  const answer = await ask('Choice: ');
  const idx = parseInt(answer, 10) - 1;
  if (idx < 0 || idx >= options.length) {
    throw new Error('Invalid selection');
  }
  return options[idx];
}
