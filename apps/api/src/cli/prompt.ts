/**
 * Terminal prompts for operator CLIs. On a terminal, a secret is read key by key in raw mode and nothing is echoed
 * (no readline involved: readline repaints the line and would echo or erase it). With piped input (scripts, tests),
 * one readline reads every answer in order, secrets included; a pipe never echoes.
 */
import { createInterface, type Interface } from "node:readline/promises";

export interface Prompter {
  ask(question: string): Promise<string>;
  secret(question: string): Promise<string>;
  close(): void;
}

export function createPrompter(input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stdout): Prompter {
  if (!input.isTTY) {
    const rl = createInterface({ input, output, terminal: false });
    const ask = async (q: string) => {
      output.write(q);
      const answer = await rl.question("");
      return answer;
    };
    return {
      ask,
      secret: async (q) => {
        const answer = await ask(q);
        output.write("\n");
        return answer;
      },
      close: () => rl.close(),
    };
  }

  // A fresh readline per visible question, closed straight after, so none is listening while a secret is typed.
  const ask = async (q: string) => {
    const rl: Interface = createInterface({ input, output, terminal: true });
    try {
      return await rl.question(q);
    } finally {
      rl.close();
    }
  };

  const secret = (q: string) =>
    new Promise<string>((resolve) => {
      output.write(q);
      let value = "";
      input.setRawMode(true);
      input.setEncoding("utf8");
      input.resume();
      const done = () => {
        input.off("data", onData);
        input.setRawMode(false);
        input.pause();
        output.write("\n");
      };
      const onData = (chunk: string) => {
        for (const ch of chunk) {
          if (ch === "\r" || ch === "\n") {
            done();
            resolve(value);
            return;
          }
          if (ch === "\u0003") {
            // Ctrl-C: leave the terminal usable.
            done();
            process.exit(130);
          }
          if (ch === "\u007f" || ch === "\b") value = [...value].slice(0, -1).join("");
          else if (ch >= " ") value += ch;
        }
      };
      input.on("data", onData);
    });

  return { ask, secret, close: () => {} };
}
