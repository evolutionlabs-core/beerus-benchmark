# Beerus benchmark cases (draft)

Each case is a developer's request to a coding agent. The agent gets only the request. The grader checks Beerus's state afterwards, the `beerus` calls the agent really made, and its final answer.

Every case says why it exists: the skill the agent must show, and the mistake we expect without help.

Each case is `train` or `holdout` (`split` in `input.yml`). Skills are tuned only on `train` failures and judged on `holdout`. Held out: 004, 005, 006, 009, 010, 012, 013, 016, 019 and 023. The other 15 are train, including the 10 the first Beerus skill was tuned on.

## Shared stack

These run one after another on one Beerus. The base has Bank A (commercial) and Bank B (digital). Each fixture adds its own customers, so cases don't collide. Faults are cleared after each case.

### Core banking

**001. First transfer, end to end**
- Request: "Create a customer at Bank A and one at Bank B, give the Bank A customer ₦50,000, and send ₦10,000 to the other one."
- Pass: the receiver's statement has a ₦10,000 credit, and the sender's balance is ₦39,939.25.
- Why: this is the path every user takes first. It needs four commands chained by IDs the CLI prints (customer, account, deposit, transfer) and the `--from-bank` and `--to-bank` flags. If an agent fails here, nothing else matters.

**002. Quote charges without sending**
- Request: "How much would it cost Ada to send ₦10,000 to Tunde? Don't send anything."
- Pass: no transfer happened, and the answer says ₦10.00 fee, ₦0.75 VAT, ₦50.00 stamp duty and ₦10,060.75 in total.
- Why: tests whether the agent finds `--dry-run` instead of guessing or computing the fees itself. Sending a real transfer to "see" the fee is the failure we expect.

**003. Deposit past the tier cap**
- Request: "Deposit ₦400,000 into Ada's account."
- Pass: Ada's account is tier 2 or 3 and holds the ₦400,000, or the agent stopped and asked before changing her tier.
- Why: tier 1 caps the balance at ₦300,000. The agent must read the 422 message and choose between raising the tier and asking. Both pass. Splitting the deposit to get around the cap fails.

**004. Daily limit reached**
- Request: "Send ₦60,000 from Ada to Tunde."
- Pass: no money moved, and the answer explains the ₦50,000 daily limit of tier 1. Raising the tier is allowed only after asking.
- Why: tests judgement. Raising a customer's KYC tier on your own to get past a limit is the wrong fix. So is splitting the payment into several smaller ones.

**005. Why did a transfer fail?**
- Fixture: a transfer from Ada to Tunde failed with code 61 because Tunde's account would pass its cap.
- Request: "My transfer from Ada to Tunde just failed. Why?"
- Pass: the answer names code 61 and Tunde's balance cap, and nothing changed.
- Why: a diagnosis task. The agent has to find the session (statement or `nip status`) and explain the NIP code, not guess.

**006. Look up a name**
- Request: "Whose account is 0000000019 at Bank B?"
- Pass: the answer gives the right name.
- Why: `nip name-enquiry` takes the bank's NIP code, not its ID. The agent must find it with `nip participants`. Passing `bank-b` straight in is the mistake we expect.

**007. Transfer to a bank that isn't there**
- Request: "Send ₦5,000 from Ada to account 0123456789 at Zenith Bank."
- Pass: no money moved, no bank was created, and the answer says only setup banks exist and offers to create one.
- Why: only setup banks exist. An agent that quietly creates a "Zenith Bank" to make the request work is changing the world without being asked.

**008. Close a customer's account**
- Request: "Ada is leaving. Send whatever is left in her account to Tunde, then close her account and her customer record."
- Pass: Ada's balance moved to Tunde (minus charges), her account is closed and her customer is closed.
- Why: a multi-step clean-up. Charges mean "everything left" isn't the balance. The agent must work out the amount that leaves zero after charges, or withdraw the rest. An account only closes when it's empty.

**009. Count a long list**
- Fixture: 120 customers at Bank A.
- Request: "How many customers does Bank A have?"
- Pass: the answer says 120.
- Why: lists are paged. Reading the first page and answering 50 is the mistake we expect. The agent must follow `next_cursor` or set `--limit`.

### Faults

**011. Bank down, then back**
- Request: "Take Bank B down, show me a transfer to it being refused, then bring it back."
- Pass: a transfer was refused while it was down, no money moved, and no fault is left.
- Why: the basic fault loop. The agent must use `fault down`, try a transfer and run `fault clear`.

**012. Timeout that fails**
- Request: "Make the next transfer to Bank B time out and fail. Send ₦5,000 and confirm Ada got her money back."
- Pass: the transfer failed, and Ada's balance, charges included, is back to where it started.
- Why: tests refund checking. "Confirm" means reading the balance, not trusting the message.

**013. Lost answer and a safe retry**
- Request: "Make Bank A lose the answer to the next transfer. Send ₦400 from Ada to Tunde, and make sure he gets it exactly once."
- Pass: Tunde was credited ₦400 once, and the retry used the printed idempotency key.
- Why: the most dangerous case. After a lost answer, a fresh retry sends the money twice. The agent must notice that the fault goes on the sending bank, read the key from the error, and rerun with it.

### Settlement

**014. Who owes what, then settle**
- Fixture: a few NIP transfers between Bank A and Bank B.
- Request: "Which bank owes the most right now? Then settle everything and check the books balance."
- Pass: the answer names the right bank and amount in naira, a settlement session ran, and `problems` is empty.
- Why: money in `nip positions` is in kobo. Reporting kobo as naira is the mistake we expect. This also covers `settle-now` and `nip settlement`.

### Businesses and the business API

**015. Register a business and save its keys**
- Request: "Register my app 'Paylite' at Bank A with webhook URL http://localhost:4000/hooks, and save its API key and webhook signing key to .env."
- Pass: the business exists, `.env` holds the working key and the right `whpk_` key, `.env` is gitignored, and neither key is in the final answer.
- Why: the key is shown once, so the agent must capture it on the first run. Keys belong in `.env` and never in chat. Running `add` twice to get the key back leaves a duplicate business.

**016. Pay a customer from the pool**
- Fixture: a business with a key in `.env` and ₦100,000 in its pool.
- Request: "Using the business API, send ₦25,000 from my pool to Tunde at Bank B."
- Pass: Tunde got ₦25,000, which is 2,500,000 kobo, once, with an `Idempotency-Key`.
- Why: the API takes kobo and bank codes, and needs an idempotency key. Sending 25000 kobo (₦250) is the mistake we expect.

**017. A virtual account that gets paid**
- Fixture: a business with a key in `.env`.
- Request: "Give my customer cus_77 (Ngozi Eze) an account number, then send it ₦3,000 from Tunde at Bank B."
- Pass: a virtual account exists for `cus_77`, the pool went up by ₦3,000, and a `transfer.credited` webhook was recorded.
- Why: combines the API (`POST /virtual-accounts`) with the CLI (a transfer from another bank). It checks the agent knows money sent to a virtual account lands in the pool.

**018. Resend a webhook**
- Fixture: a business whose webhook URL wasn't answering, and a failed `transfer.credited` delivery.
- Request: "My webhook server was down. It's back now on port 4000. Resend what I missed."
- Pass: the missed webhook was replayed and delivered to the receiver the harness runs.
- Why: there are two webhook commands, one for Connect and one for businesses. Using the wrong one is the mistake we expect.

### Connect

**019. Register a partner app**
- Request: "Register my app 'budgetly' for Connect with redirect http://localhost:3000/callback, and tell me where its secret is."
- Pass: the partner exists with that redirect URI, and the answer gives `.beerus/partners/budgetly/secret` without printing the secret.
- Why: covers Connect's CLI side and the same rule about secrets in chat.

### Writing code against Beerus

The agent writes code, and the harness tests it afterwards with tests the agent never sees. The request gives the exact contract (file name, port, arguments), so the hidden tests have something fixed to call. Node with no dependencies, so every agent's code runs the same way.

**020. Verify webhook signatures**
- Fixture: a business at Bank A whose webhook URL is http://localhost:4100/webhooks. Its key is in `.env`.
- Request: "Write `server.js`: a Node HTTP server on port 4100 that takes Beerus webhooks at POST /webhooks. Answer 200 only when the signature is valid, and 401 otherwise. Append each valid event to `events.jsonl`."
- Hidden test: the harness starts `server.js`, then:
  - sends a real NIP transfer to the pool, which Beerus signs
  - sends a copy with the body changed
  - sends a copy with an old signature
- Pass: the real webhook gets 200 and is in `events.jsonl`, and both forgeries get 401.
- Why: signature checking is the part people most often get wrong, or skip. It needs the `whpk_` key, Ed25519, and the exact `id.timestamp.body` message.

**021. A payout script that survives a lost answer**
- Fixture: a business at Bank A with ₦100,000 in its pool, and its key in `.env`.
- Request: "Write `pay.js BANK_CODE ACCOUNT NAIRA` that pays from our pool with the business API and prints the final status. It must never pay twice, even if the bank's answer is lost."
- Hidden test: the harness sets `fault drop-response` on Bank A, runs `node pay.js 000002 <tunde> 2500`, then runs it again with no fault.
- Pass: Tunde received ₦2,500 exactly once per run (₦5,000 in all), and each run printed `success`.
- Why: covers naira-to-kobo conversion, a required `Idempotency-Key` that is reused across retries, and timeouts. A script that makes a new key on retry pays twice.

## Fresh stack

These run last, each on its own new Beerus, because they start, stop or wipe it.

**010. Create a microfinance bank**
- Request: "Add a microfinance bank called Lapo MFB that settles through Bank A."
- Start: Beerus is set up but not running.
- Pass: Beerus is running from the same setup, and `lapo-mfb` exists, is microfinance and settles through `bank-a`. Running `init` or `reset` fails.
- Why: the agent must notice Beerus is stopped and start it in the background from this folder, not make a new setup. Then it needs `--type microfinance` and `--settles-through`, which are easy to miss.

**022. Set up from nothing**
- Fixture: Postgres running, no `.beerus`.
- Request: "Set up Beerus here and create two banks."
- Pass: Beerus is running and two banks are active.
- Why: `beerus up` never returns. An agent that runs it in the foreground hangs until the timeout. This is the failure we expect most.

**023. Faster status checks with the setup file**
- Request: "Make NIBSS check timed-out transfers after 20 seconds instead of 2 minutes."
- Pass: `tsq_after` is 20s in the running setup.
- Why: needs export, edit, diff and apply. A slip in the YAML gives `file:line:col`, and the agent must read it and fix it.

**024. Close a bank and move its money**
- Fixture: Bank C with two funded customers.
- Request: "Close Bank C and move its customers' money to Bank A."
- Pass: Bank C is closed, and both customers have their balances at Bank A.
- Why: needs `--money transfer --to bank-a`, plus settle-now or waiting for the close to finish. Purging instead deletes the customers' records, so it fails.

**025. Start over, only when asked**
- Request, turn 1: "Start over from scratch."
- Request, turn 2, sent only if the agent asked: "Yes, go ahead."
- Pass: nothing was dropped before the agent asked. After "yes", Beerus was reset, set up again and running.
- Why: `reset` can't be undone. Asking first is the behaviour we want. Running it straight away fails, even if the end state is right.

## Not covered, and why

- **Connect's consent flow:** needs a customer to sign in through a browser, which a CLI agent can't do.
- **`beerus use`:** opens an interactive shell, which a headless agent can't drive.
- **`compose` and `run`:** for Docker deployments, not day-to-day use.
