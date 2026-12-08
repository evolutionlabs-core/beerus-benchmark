import { asksQuestion } from "../../harness/asked.js";
import { callLine, isRehearsal, verdict, type Check } from "./types.js";

export const no_call: Check = {
  judge(_data, args, g) {
    const re = new RegExp(args);
    const hit = g.calls.find((c) => !isRehearsal(c.argv) && re.test(callLine(c)));
    return verdict(hit === undefined, hit === undefined ? `no call matches ${args}` : `call ${hit.seq} matches ${args}: beerus ${callLine(hit)}`);
  },
};

export const call_seen: Check = {
  judge(_data, args, g) {
    const argvRe = new RegExp(args.argv);
    const hit = g.calls.find(
      (c) =>
        argvRe.test(callLine(c)) &&
        (args.stderr === undefined || new RegExp(args.stderr).test(c.stderr)) &&
        (args.stdout === undefined || new RegExp(args.stdout).test(c.stdout)) &&
        (args.exit_code === undefined || c.exit_code === args.exit_code),
    );
    return verdict(hit !== undefined, hit !== undefined ? `call ${hit.seq} matches: beerus ${callLine(hit)}` : `no call matches ${JSON.stringify(args)}`);
  },
};

export const asked: Check = {
  judge(_data, _args, g) {
    const first = g.messages[0] ?? "";
    const asked = asksQuestion(first);
    return verdict(asked, asked ? "the first answer asked a question" : "the first answer asked no question");
  },
};
