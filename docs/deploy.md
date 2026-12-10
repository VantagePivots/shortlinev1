# Running Tabulary

This is the one supported way to run Tabulary: one Linux machine with systemd, PostgreSQL on the same machine, a reverse proxy in front, and a nightly backup. The commands assume Debian or Ubuntu. Where a step is not proven, section 9 says so.

To run it on a Windows PC instead, follow `docs/host-on-windows.md`; to move from that PC to this kind of server, its last section says how.

Run one server process. Several limits (three uploads at once per person, four reads at once per account, file downloads included) are counted in the process's memory, and two processes sharing one files directory cut off each other's unfinished uploads.

## 1. What it needs

- One machine with Node 24 (`node --version` prints `v24.` and a number).
- PostgreSQL 16, the server and its client tools `psql`, `pg_dump` and `pg_restore`. The backup and the restore run the client tools, and a restore refuses a `pg_restore` or `psql` older than 16.10. A distribution's own `postgresql-client` package can be another major version, so install `postgresql-client-16` from the PostgreSQL project's repository (<https://wiki.postgresql.org/wiki/Apt>). `pg_dump --version` should print 16.10 or newer. If the tools are not on the path, set `PG_BIN` (section 2).
- A reverse proxy that terminates TLS (section 4). `deploy/Caddyfile` is one.
- A domain name that points at the machine.
- A directory for attached files on a disk that is backed up, and a second directory for the backups themselves, which must also be copied off the machine (section 6). Both fill with the number of accounts, so size them first (section 6, "How big the disk must be"), and keep the files on a volume of their own, so that a full files disk cannot stop the database.
- `git`, and a firewall you control.

Things only you have, and where each goes, are in section 10. Read it before you start: the server will not serve real people until they are in place.

## 2. The variables

The server reads these and nothing else. The operator's commands and the backup read the same ones. They go in `/etc/tabulary/env`, one `NAME=value` a line, with no quotes and no spaces around the `=`. A comment line starts with `#`. The file is readable by the service's user only. systemd reads each line literally, and the helper in section 3 reads the same file with `sh`, so a value must read the same both ways: it may hold letters, digits and `_ - . / : @ % + = , ? ~`, and nothing else. A space, a quote, `$ & ; ( ) * ! < > | # \` or a backtick breaks the helper or changes the value. Where a value is a web address with a password in it (`DATABASE_URL`, `SMTP_URL`), write each such character as its percent code (`%24` for `$`, `%26` for `&`, `%21` for `!`, `%2A` for `*`, `%27` for `'`, `%28` and `%29` for the brackets, `%20` for a space, `%23` for `#`); `encodeURIComponent` leaves `! * ' ( )` as they are, so write those four by hand. A generated password of hexadecimal digits needs none of this. `.env.example` lists the same variables for development; a real server does not use that file.

A real server (anything without `TABULARY_DEV=1`) refuses to start unless `PUBLIC_URL` starts with `https://`, `DATABASE_URL` does not still have the development password, `SMTP_URL` is set, `MAIL_FROM` is not an address at an example domain, `PAYMENTS=stripe`, the Stripe key is not a test key, and `TRUST_PROXY=1`. It prints every problem it finds, naming variables and never their values, and exits. `CLOSED_TESTING=1` lifts only two of these, `SMTP_URL` and `PAYMENTS=stripe`, and only while sign-up is closed (the legal text or the support address is still to come); it is for a server that the owner and a few people he made accounts for use, and it is not the way to run for strangers.

| Variable | What it is for | Secret | Example |
| --- | --- | --- | --- |
| `DATABASE_URL` | The PostgreSQL connection string, with the database user and its password. Required. Percent-encode any character in the password that is not a letter or digit, or make the password hexadecimal. | yes | `postgres://tabulary:<48 hex digits>@localhost:5432/tabulary` |
| `PORT` | The port the server listens on. | no | `3000` (the default) |
| `HOST` | The address the server listens on. Not set, it is `127.0.0.1`: this machine only, which is where the proxy is. The container image sets `0.0.0.0` inside the container, whose port the compose file publishes on this machine only. With `TABULARY_DEV=1` the default is every address. | no | not set |
| `PUBLIC_URL` | Where people reach the web app. Emailed links and the payment provider's return addresses start with it. Required, and `https://` on a real server. Only the address: no path after it, and a closing slash is removed. | no | `https://tabulary.example.com` |
| `TABULARY_DEV` | Development only: turns on the development routes, the stand-in payment provider and cookies without `Secure`. Never set it on a real server. | no | not set |
| `STATEMENT_TIMEOUT_MS` | The longest one database statement may run, in milliseconds, 1000 to 120000. | no | `15000` (the default) |
| `FILES_DIR` | The folder where attached files are kept. Required. It is the one folder the service may write to, and the backup reads it. | no | `/var/lib/tabulary/files` |
| `ACCOUNT_FILE_QUOTA_BYTES` | The most bytes of files one paying account (or one kept without charge) may hold. An account that has never paid, in its trial, may hold 500 MB whatever this says, or this number if it is smaller. Set it from the size of the disk (section 6). | no | `5368709120` (5 GB, the default) |
| `SMTP_URL` | Where mail is handed over. `smtp://` starts in the clear and is upgraded with STARTTLS (port 587 unless given); `smtps://` is TLS from the first byte (465). Required on a real server. Percent-encode the user name and password. | yes | `smtp://user:password@smtp.provider.example:587` |
| `MAIL_FROM` | The address every mail is from. Required when `SMTP_URL` is set. | no | `hello@<your domain>` |
| `PAYMENTS` | Which payment provider is used. `stripe` on a real server; `standin` takes no payment and is for development. Required unless `TABULARY_DEV=1`. | no | `stripe` |
| `STRIPE_SECRET_KEY` | Stripe's secret API key. Required with `PAYMENTS=stripe`. The server refuses a test key. | yes | `<the live secret key from Stripe>` |
| `STRIPE_WEBHOOK_SECRET` | The signing secret of the webhook endpoint you create in Stripe (section 10). Must start `whsec_`. Required with `PAYMENTS=stripe`. | yes | `whsec_<from Stripe>` |
| `STRIPE_PRICE_STARTER` | The id of the Stripe price for the starter plan. Required with `PAYMENTS=stripe`. | no | `price_<from Stripe>` |
| `STRIPE_PRICE_FARM` | The id of the Stripe price for the farm plan. Required with `PAYMENTS=stripe`. | no | `price_<from Stripe>` |
| `STRIPE_PRICE_OPERATION` | The id of the Stripe price for the operation plan. Required with `PAYMENTS=stripe`. | no | `price_<from Stripe>` |
| `TRUST_PROXY` | Set to `1` when the server runs behind a reverse proxy, so each visitor is counted by their own address. Required on a real server. | no | `1` |
| `WEB_DIR` | The folder of the built web app (`web/dist`). When it is set the server gives the app's pages and files itself (a file, a folder's own page, `app.html` for any other address, a gzip copy to browsers that take one, and the same headers as `deploy/Caddyfile`), so a host whose only front is a tunnel needs no proxy. Not set, the server serves `/api/` only and a proxy serves the files (section 4). `compose.prod.yml` sets it to the folder inside the image. | no | not set |
| `CLOSED_TESTING` | Set to `1` on a real server that only people given accounts by hand use (`docs/host-on-windows.md` is the guide that uses it). Payments may then be `PAYMENTS=standin` and `SMTP_URL` may be left out, so mail is only written to the server's log. Every other check still holds, and the server will not start once sign-up would be open, so strangers never reach the stand-in payments. | no | not set |
| `PG_BIN` | The folder where `pg_dump`, `pg_restore` and `psql` are, when they are not on the path. | no | `/usr/lib/postgresql/16/bin` |

The operator's commands and the backup load the server's configuration, so they need the same environment as the server: `DATABASE_URL`, `PUBLIC_URL`, `FILES_DIR` and `PAYMENTS`, and with `PAYMENTS=stripe` also the three `STRIPE_PRICE_` variables, `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. Add `SMTP_URL` and `MAIL_FROM` for `mail-test` and `check` to reach the mail server. A command run without them stops and names what is missing. Every command in this guide is run through the helper defined in section 3, which gives it that environment.

## 3. First start

1. Make the service's user and the folders it uses.

   ```
   sudo useradd --system --user-group --create-home --shell /usr/sbin/nologin tabulary
   sudo install -d -o tabulary -g tabulary -m 750 /var/lib/tabulary/files /var/backups/tabulary /var/backups/tabulary-deleted
   ```

2. Get the code and give it to that user. Use the address of your own repository.

   ```
   sudo git clone <your repository's address> /opt/tabulary
   sudo chown -R tabulary:tabulary /opt/tabulary
   ```

3. Make the database and its user. Type the user's password when asked; make it with `openssl rand -hex 24`.

   ```
   sudo -u postgres createuser --pwprompt tabulary
   sudo -u postgres createdb -E UTF8 -O tabulary tabulary
   ```

   The user is an ordinary one that owns its database; it needs nothing more, for the server, the backup or a restore. Tabulary needs a UTF8 database and the server refuses to start on any other. If `createdb` complains that template1 has another encoding, add `-T template0 --locale=en_US.UTF-8`.

   Check it: `psql "postgres://tabulary@localhost/tabulary" -c "select 1"` asks for the password and prints one row. If it is refused, PostgreSQL is not accepting password logins on `127.0.0.1`; see `pg_hba.conf`.

4. Write the environment file, section 2, readable by the service's user only.

   ```
   sudo install -m 600 -o tabulary -g tabulary /dev/null /etc/tabulary/env
   sudoedit /etc/tabulary/env
   ```

   (If `/etc/tabulary` does not exist, `sudo mkdir /etc/tabulary` first.) A real server's file looks like this, with your values:

   ```
   DATABASE_URL=postgres://tabulary:<password>@localhost:5432/tabulary
   PUBLIC_URL=https://<your domain>
   FILES_DIR=/var/lib/tabulary/files
   PAYMENTS=stripe
   STRIPE_SECRET_KEY=<the live secret key from Stripe>
   STRIPE_WEBHOOK_SECRET=<the endpoint's signing secret>
   STRIPE_PRICE_STARTER=<price id>
   STRIPE_PRICE_FARM=<price id>
   STRIPE_PRICE_OPERATION=<price id>
   SMTP_URL=<your mail provider's address>
   MAIL_FROM=<the address mail is from>
   TRUST_PROXY=1
   ```

5. Install what it runs on and build the web app, as the service's user.

   ```
   cd /opt/tabulary
   sudo -u tabulary npm ci
   sudo -u tabulary npm run build -w web
   ```

   Always `npm ci` as it is written: do not add `--omit=dev` and do not set `NODE_ENV=production`. The server starts through `tsx` and the web app builds with Vite, and both are development dependencies. The build ends with `built in` and a time, and `web/dist/` then holds `app.html`, `index.html`, `robots.txt` and the folders `pricing`, `terms`, `privacy` and `assets`. The public pages are written at this build from the legal text, the plans and the support address as they are then, which is why a change to any of them needs the build again (section 7).

6. Put the units in place. Check first that `command -v npm` prints `/usr/bin/npm`; if it prints another path, change the `ExecStart=` line of `deploy/tabulary.service` to that path.

   ```
   sudo cp deploy/tabulary.service deploy/tabulary-backup.service deploy/tabulary-backup.timer /etc/systemd/system/
   sudo systemctl daemon-reload
   ```

7. Define the helper that runs a command with the server's environment, as the service's user, in the repository. Every command below that starts `slrun` uses it. Put the line in your shell's startup file to keep it.

   ```
   slrun() { sudo -u tabulary sh -c 'set -a; . /etc/tabulary/env; cd /opt/tabulary && exec "$@"' slrun "$@"; }
   ```

8. Ask whether this server may serve real people.

   ```
   slrun npm run admin -- check
   ```

   It prints one line for each thing that stands against it, starting `Against it:`, then the things that are fine, and ends `Ready.` with exit code 0 only when nothing stands against it. Otherwise it ends `Not ready: <n> things stand against serving real people.` and exits 1. Put each right and run it again until it says `Ready.` Nothing is sent to the payment provider; it does connect to the mail server and sign in. The lines that start `Against it: Sign-up would be closed` name the legal text and the support address (section 10); the server starts without them but nobody new can sign up until they are done. A database that was never migrated does not show in `check`; step 9 does that.

9. Start the server.

   ```
   sudo systemctl enable --now tabulary
   ```

   The server runs its own migrations when it starts, under a lock, so a database that was never migrated is migrated by starting the server once. Until then the operator's commands answer `That did not work: relation "core.accounts" does not exist` and nothing else works. Check:

   ```
   systemctl status tabulary
   journalctl -u tabulary -n 20
   curl -fsS http://localhost:3000/api/health
   ```

   `status` says `active (running)`, the journal has a line with `Server listening at`, and `curl` prints `{"ok":true}`. If the server will not start, the journal has `Tabulary will not start:` and a line for each problem, and systemd tries again every five seconds; fix the file and `sudo systemctl restart tabulary`.

   If the legal text is still to come, the journal also has `Sign-up is closed:` and the reason. Everyone who has an account is served; nobody new can sign up.

Then set up the proxy (section 4) and the backups (section 6).

## 4. The proxy

Tabulary is two things behind one address: the files in `web/dist`, and the server on its port for everything under `/api/`. The proxy must:

- serve `web/dist`: the file when there is one, a folder's `index.html`, and `app.html` for any other address (the app draws its own screens, such as `/apps` and `/account`);
- pass `/api/` to the server on its port, `localhost:3000` unless you set `PORT`. The route `/api/billing/events` is the payment provider's and is passed like any other;
- pass request bodies of 25 MB for an upload (with its preview) and 20 MB for an import;
- not hold a request body back until it is whole: the server refuses a file that is too large or not allowed as soon as it sees the start, and the upload's progress means nothing if the proxy has read it all first;
- let a request last 30 minutes;
- pass the response header `X-File-Size`, and not hold an export's answer back until it is whole: the page saves no export whose size does not match that header;
- end a download that has stalled, with a limit on the time the proxy waits to send;
- set `X-Forwarded-For`: the proxy appends the client's address to `X-Forwarded-For`, and the server (with `TRUST_PROXY=1`) takes the last entry as the visitor, from one proxy and no more.

The server's own port must be closed to everything but the proxy. The sign-up limit, 10 an hour from one network address, depends on that header; a visitor who can reach the port directly can write the header himself and sign up as often as he likes. The server listens on `127.0.0.1` unless `HOST` says otherwise, so nothing outside the machine reaches it; do not set `HOST` to anything else on a machine with a proxy, and still close the port in the firewall, so that a change of that setting is not what lets the world in:

```
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

Port 3000 is not in that list. If the proxy is not on this machine, the server must listen on an address the proxy can reach (`HOST`), and only the proxy may be let through to it. Check it from another machine: `curl -m 5 http://<the machine's address>:3000/api/health` must fail to connect. (Docker's published ports bypass `ufw`; `compose.prod.yml` publishes only on `127.0.0.1` for that reason.)

`deploy/Caddyfile` does all of this for Caddy. Each directive in it is named in a comment with the Caddy page it comes from. It was written to that documentation and not run (section 9). To use it:

1. Install Caddy from its own repository (<https://caddyserver.com/docs/install>).
2. `sudo cp /opt/tabulary/deploy/Caddyfile /etc/caddy/Caddyfile`, and put your domain where it says `tabulary.example.com`. Caddy then gets and renews its certificate by itself, which needs ports 80 and 443 open and the domain pointing at the machine.
3. `caddy validate --config /etc/caddy/Caddyfile` must say the configuration is valid. Then `sudo systemctl reload caddy`.

Check it, from anywhere:

```
curl -sI https://<your domain>/                      # 200, text/html
curl -sI https://<your domain>/pricing               # 200
curl -sI -H 'Accept: text/html' https://<your domain>/apps   # 200: app.html
curl -fsS https://<your domain>/api/health           # {"ok":true}
curl -s -X POST -H 'Content-Type: application/json' -d '{}' https://<your domain>/api/billing/events   # 400, "That delivery could not be read"
```

The last one reaches the server and is refused because it has no signature from Stripe, which is the answer you want.

With another proxy, each point above is a setting you must find in its documentation; the defaults of most proxies break at least the buffering of request bodies and the 30 minutes.

## 5. Where logs go

The server writes to its standard output and the service keeps it in the journal: `journalctl -u tabulary`. Each request is two JSON lines: `incoming request` on arrival, and `request completed` with the answer's `statusCode` and `responseTime`. Besides those, a line is written for every mail given up, every record count corrected and every request the payment provider refused. A line with `"level":50` is an error and `"level":40` a warning.

After a bad day:

```
journalctl -u tabulary --since yesterday | grep -E '"level":(50|60)'
journalctl -u tabulary --since yesterday | grep -E 'mail given up|record count corrected|payment provider'
```

- `mail given up`: a mail failed for good (a refused address, or retries used up). `slrun npm run admin -- mail` lists the last 30 days with the reason each gave. Several in a row means the mail provider, `SMTP_URL` or `MAIL_FROM` is wrong; `slrun npm run admin -- mail-test <your address>` tells you which.
- `record count corrected`: the count an account is held to disagreed with what was counted, and was put right. The line gives both numbers. Once in a while is expected after a crash; the same account again and again is a fault to look into. `slrun npm run admin -- recount <account>` counts it afresh.
- `the payment provider refused a request`: Stripe answered a call with an error. The line has the call, the status, Stripe's `type` and `code`, and `requestId`, which you can look up in Stripe's dashboard under Developers, Logs. A secret is never written to the log.
- `a delivery from the payment provider could not be applied and was given up`: Stripe answered about an event but it could not be applied for a day (a database refusal, or no account found). The line has its `eventId` and `type`; Stripe's dashboard shows the delivery. It never follows a time when Stripe could not be reached: events wait for Stripe however long that is, and are not given up for it. An event Stripe can never answer for is tried again, and logged, once a pass, after the others.
- `one active subscription replaced another; the old one may still be billing`: an account's payment details were changed to a new subscription while the old one was live. The line has both ids; stop the old one in Stripe's dashboard, or the customer is charged twice.
- `a plan given by Tabulary now has a subscription that charges`: an account whose plan the operator gave it (`comp`) paid a payment page it had left open, because Stripe could not be asked to close the page when the plan was given. The account keeps the plan Tabulary gave, and the line has the account's id and the subscription's. Stop that subscription in Stripe's dashboard, or the customer is charged for it.
- `a subscription has a price that is no plan of ours`: Stripe sent a subscription whose price is none of the three in `STRIPE_PRICE_`. The line has its id. Give Tabulary a Stripe account of its own, or at least a webhook endpoint of its own with only Tabulary's prices behind it, so that another product's subscriptions are never sent to it; a subscription that is not the account's present one or its own checkout's is not taken as its plan either way.
- `the billing clock could not see to an account`: the ten-minute pass that ends trials and graces, sends reminders and recounts records could not deal with one account. The line has its id and the reason; the pass goes on with the others and tries again.
- `an account that was to be paused was left as it is: the payment provider could not be asked first`: the billing clock would have paused an account that has a plan or a payment page at Stripe, and Stripe could not be asked whether it was paid. Nobody is paused before Stripe has been asked; the line has the account's id, and the next pass tries again. Several in a row means Stripe or the network.
- `a checkout that was not handed out could not be ended`: a payment page was made for a person while their account changed (paid, given a plan, paused), and Stripe could not be asked to close it. Nobody was given its address, and Stripe closes it by itself 35 minutes after it was made. The line has the account's id and the checkout's.
- `a checkout that was left could not be ended`: a person came back from the payment page without paying and Stripe could not be asked to close it. The person is sent on to the account page; the page closes by itself within 35 minutes, and the next press of `Add payment details` ends it first.
- `a delivery from the payment provider found no account and was given up`: a Stripe event named a subscription that no account has (for a deleted account whose plan was not stopped, or for another product). The line has its `eventId` and `type`.
- `Database connection error`: PostgreSQL dropped a connection. `curl -fsS http://localhost:3000/api/health` answers `503` while the database cannot be reached, and `{"ok":true}` when it can. Watch that address from outside the machine as your check that the site is up.

journald drops its oldest lines when it reaches its size limit. If you want a longer history, set `SystemMaxUse=` in `/etc/systemd/journald.conf`.

## 6. Backups

The timer runs `scripts/backup.sh --all --out /var/backups/tabulary` every night at 03:15 (the machine's time) and keeps 14 days of each account. Start it:

```
sudo systemctl enable --now tabulary-backup.timer
systemctl list-timers tabulary-backup.timer
sudo systemctl start tabulary-backup.service
journalctl -u tabulary-backup -n 30
```

`list-timers` shows the next run at 03:15. The manual run prints a line for each table of each account and ends `Made <n> backups in /var/backups/tabulary; none failed.` (`Made 0 backups` before anyone has signed up.) The service exits with a failure when any account's backup failed, so `systemctl --failed` shows a bad night; the journal says which account.

Each account's backup is a folder, `/var/backups/tabulary/<account id>/<stamp>/`, with its records, its files and a manifest holding a checksum of every part. A backup that cannot be read back is not kept. An account's newest backup is never removed, even when it is older than 14 days, so a deleted account keeps its last one until you remove it. To change the 14 days, add `--keep-days <n>` to the timer's service file.

What is not in a backup: sign-ins, emailed links (verification, invitation and password reset), mail waiting to be sent, imports in progress, failed sign-in and request counts, and the payment provider's stored deliveries. A restored account's people sign in afresh with the password they had, and any invitation or reset link that was waiting has to be sent again.

**A copy of `/var/backups/tabulary` must leave the machine.** A backup on the disk that died is no backup. Use your host's snapshot of the disk, or a copy you set up yourself, for example `rsync -a /var/backups/tabulary/ <user>@<other machine>:tabulary-backups/` from a nightly job at about 04:30. Check that a copy arrives and that you can restore from the copy, not only from the original. The folder is owned by the service's user and closed to others; give the account that copies it read access.

### How big the disk must be

Two things grow with the number of accounts, and a full disk stops the database for everyone.

- **Files.** One account may hold `ACCOUNT_FILE_QUOTA_BYTES` of files (5 GB unless you set it), and an account that has never paid may hold 500 MB. Count the worst case: 500 MB for each account in its trial, plus the quota for each paying account. Sixteen accounts at the default quota are 80 GB. Strangers can sign up and get a trial with no card, so the trial's 500 MB is what to multiply by the number of sign-ups you will allow, not the number you expect to keep. Set `ACCOUNT_FILE_QUOTA_BYTES` so that the quota times the accounts you expect to be paying, plus 500 MB times the accounts in a trial, is well under the disk.
- **Backups.** Each night's backup of an account holds its own copy of the account's files (its `files` folder) and a dump of its data, and 14 nights are kept. The folder therefore needs about 14 times the files plus 14 times the data, and the copy that leaves the machine needs as much again where it goes. The newest backup of an account is kept however old it is, and the folder of deleted accounts (section 8) is never emptied.

Put `FILES_DIR` on a volume of its own (and the backups on another), so that a files disk that fills up cannot stop PostgreSQL. Watch the free space of all three: `df -h /var/lib/tabulary/files /var/backups/tabulary /var/lib/postgresql`, from a job that mails you, or from your host's own alerts. A quota is reached with a message to the person (`This account's file storage is full`); a full disk is not announced to anyone.

### Looking at one account from a backup, and getting one record back for a customer

A restored copy holds a customer's people, their data and anything that was waiting to run. Anything that runs on it acts on the real world: an automation's email goes to the real people it names, the billing clock writes to the account's owner, and a server holding the live payment settings would talk to the payment provider about the real customer. So nothing here starts a server on a restored copy except one that cannot do any of that, and nothing needs one: what you want from a copy is read with `psql` and the operator's commands.

A restore goes into a database that already has Tabulary's tables in it. It never overwrites: an account that is already there, or a person whose address is already used there, refuses the restore and nothing is written. So it is always done into a scratch database, never the live one (section 6, "Putting a deleted account back", is the one use of the live one).

First define a second helper beside `slrun` (section 3, step 7). It runs a command in the server's environment with the settings that make a copy harmless, each one read from the code: `TABULARY_DEV=1` (a server without it refuses `PAYMENTS=standin` and an empty `SMTP_URL`), `PAYMENTS=standin` (the stand-in provider takes no payment and calls nobody; the live Stripe settings in the file are not read), `SMTP_URL=` and `MAIL_FROM=` empty (no mail server: every mail, an automation's email included, is only printed to the server's output), `HOST=127.0.0.1` (listens on this machine only; `TABULARY_DEV=1` would otherwise listen on every address), `PUBLIC_URL=http://localhost:3001` (the printed links do not point at the live site), and the scratch database and files folder in place of the live ones. The line assumes `DATABASE_URL` has no `?` part.

```
slscratch() { slrun sh -c 'DATABASE_URL="${DATABASE_URL%/*}/tabulary_scratch" TABULARY_DEV=1 PAYMENTS=standin SMTP_URL= MAIL_FROM= HOST=127.0.0.1 PORT=3001 PUBLIC_URL=http://localhost:3001 FILES_DIR=/var/tmp/tabulary-scratch-files exec "$@"' sh "$@"; }
```

Never start a server on a copy with the live mail or payment settings: not by `systemctl`, not by a second `slrun npm run start`, not in a container given the environment file.

1. Make the scratch database and a files folder, and give the database its tables by starting the server on it once under `slscratch`. The database is empty, so nobody is mailed and nothing is charged. Stop it with Ctrl-C when the journal line `Server listening at http://127.0.0.1:3001` has appeared; the port is not reachable from outside the machine.

   ```
   sudo -u postgres createdb -E UTF8 -O tabulary tabulary_scratch
   sudo -u tabulary mkdir -p /var/tmp/tabulary-scratch-files
   slscratch npm run start -w server
   ```

2. Restore the backup into it. `--to` takes the database's name (on the server `DATABASE_URL` names) or a URL without a password in it; the password stays in the environment.

   ```
   slrun scripts/restore.sh --from /var/backups/tabulary/<account id>/<stamp> --to tabulary_scratch --files-dir /var/tmp/tabulary-scratch-files
   ```

   It prints a line for each table and ends `Restored "<account name>" (<account id>) into tabulary_scratch, its files into /var/tmp/tabulary-scratch-files.` The restore is one transaction: it all goes in or none of it does. It refuses a backup that was cut short or changed, and a `pg_restore` or `psql` older than 16.10. Do not start a server on the scratch database now that it holds the account.

3. Look at it with the operator's commands and `psql`, both of which only read:

   ```
   slscratch npm run admin -- show <account id>
   sudo -u postgres psql tabulary_scratch -c "select name from core.accounts"
   ```

   `\dn` in `psql` lists the schemas; the account's is `acct_<its id without dashes>`.

4. To get one record back for a customer, find it in the copy and give it back through the app, so that it is counted and held to the account's cap like any other record. Do not write rows into the live database with SQL.

   1. Choose the backup that was made before the record was lost: the folder names under `/var/backups/tabulary/<account id>/` are the times they were made. The record must be in it, or no backup has it.
   2. Do steps 1 and 2 with that folder.
   3. Find the table and the name of each of its columns. A table of the account is `acct_<account id without dashes>.t_<table id without dashes>`; a field is a column `f_<field id without dashes>`; the record's own number is the column `id`.

      ```
      sudo -u postgres psql tabulary_scratch -c "select t.name as \"table\", format('acct_%s.t_%s', replace(a.account_id::text, '-', ''), replace(t.id::text, '-', '')) as \"read it from\" from core.tables t join core.apps a on a.id = t.app_id where a.account_id = '<account id>' order by 1"
      sudo -u postgres psql tabulary_scratch -c "select f.name, 'f_' || replace(f.id::text, '-', '') as \"column\" from core.fields f where f.table_id = '<table id>' order by f.position"
      ```

   4. Read the record: `sudo -u postgres psql tabulary_scratch -c "select * from acct_<...>.t_<...> where id = <number>"`, or find it by one of its columns.
   5. Tell the customer what it held, and have them add it again in the app. For several records, write them to a file with `\copy (select f_<...> as "<field name>", ... from acct_<...>.t_<...> where id in (...)) to '/var/tmp/records.csv' csv header` in `psql`, and have the customer import that file in the app (`Import records` on the table's page), which checks it and counts it. A file attached to the record is in `/var/tmp/tabulary-scratch-files/acct_<account id without dashes>/<file id>` (its name and record are in `core.files`); give it to the customer to attach again.
   6. Take the file out of `/var/tmp` when it has been given: it is a customer's data.

5. Drop it when you are done: `sudo -u postgres dropdb tabulary_scratch`, and remove `/var/tmp/tabulary-scratch-files` and anything you wrote to `/var/tmp`.

### Putting a deleted account back

Restore the account's backup into the live database. It works because the account is no longer there. The server can stay running.

```
slrun scripts/restore.sh --from /var/backups/tabulary-deleted/<account id>/<stamp> --to tabulary --files-dir /var/lib/tabulary/files
slrun npm run admin -- show <account id>
```

The account comes back as it was when it was backed up, including its plan and its state. A deleted account was paused by the operator before it was backed up, so it comes back **paused** (`show` says so), and stays so until you run `slrun npm run admin -- restore <account id>`. Its people have to sign in afresh, and any invitation that was waiting has to be sent again (section 6, "What is not in a backup"). Its subscription at the payment provider is not restored: if it was cancelled there, the account has to add payment details again; compare `show` with what Stripe says.

### Losing the machine

On a new machine do sections 1 and 3, through step 9 (which migrates an empty database), then restore each account's newest backup into `tabulary` with `scripts/restore.sh --from <folder> --to tabulary --files-dir /var/lib/tabulary/files`, one command a folder. Then `slrun npm run admin -- list` shows them.

### How much to keep, and where

- **The database** recoverable to within 15 minutes: a managed PostgreSQL with point-in-time recovery, or WAL shipping off the machine. The nightly backup in section 6 is the second line, not the first.
- **The files directory** copied off the machine nightly (section 6).
- **Three copies, on two providers, one of them off-site**: the live data, a copy at a second place with the host's or the cloud's own snapshots, and a copy at another provider.
- **How long to keep them**: 7 daily, 4 weekly and 6 monthly copies.
- **Try a restore once a month**, from the copy that left the machine, into a scratch database (section 6), and write down that you did.
- **Disk to start**: 40 GB for the database and 100 GB for files is ample for the first fifty accounts. Watch both and act at 70% full; nothing in Tabulary tells you when a disk is filling.

## 7. Updating

If the database already has accounts from before plans existed, the update that adds them (its migration runs when the server starts) gives each of them a 30-day trial from that day, and an account whose trial ends unpaid is paused. Straight after that start, give your own account, and any account that is to carry on without a plan, the plan it keeps without charge: `slrun npm run admin -- comp <the owner's email address> operation`. Otherwise it is paused a month later.

Take a backup first, so a bad update can be undone:

```
sudo systemctl start tabulary-backup.service
journalctl -u tabulary-backup -n 3
```

Then, in `/opt/tabulary`:

```
sudo -u tabulary git pull
sudo -u tabulary npm ci
sudo -u tabulary npm run build -w web
sudo systemctl restart tabulary
journalctl -u tabulary -n 20
```

The server stops taking requests, lets those running finish (at most 25 seconds) and exits; the new one migrates under a lock before it listens. `curl -fsS http://localhost:3000/api/health` answers `{"ok":true}` again within a few seconds.

A change to the legal text, to a plan or to the support address needs `npm run build -w web` and a restart: the public pages carry them from the build and the server reads them at start, and if only one has them the site and the server disagree on whether sign-up is open. Keep those edits on a branch of your own so `git pull` merges them with the update.

To go back, find out whether the update added a migration: `git diff --stat <previous commit> HEAD -- server/migrations`. If it printed nothing, the previous commit runs against the same database: `sudo -u tabulary git checkout <previous commit>`, `npm ci`, `npm run build -w web`, restart. If it printed a file, the previous commit is not promised to run against the newer database. Go back by making a new database, starting the previous commit on it once (section 6, step 1), restoring every account from the backup you took before the update, and pointing `DATABASE_URL` at it.

## 8. Looking after accounts

An account is named by its id or by its owner's email address. Every command loads the server's configuration, so each is run through `slrun`, which gives it the server's environment. `npm run admin -- help` prints the list below; anything else, or nothing, prints it and exits 1.

```
slrun npm run admin -- add-account "Calaway Farms" owner@farm.example   # makes an account and its owner with no password, and a link to choose one
slrun npm run admin -- add-account "Calaway Farms" owner@farm.example --comp   # the same, on a plan given by Tabulary (the operation plan), so no trial ends
slrun npm run admin -- password-link owner@farm.example      # a new link to choose a password, for a person with or without one; older links stop working
slrun npm run admin -- list                                  # every account: id, name, owner, plan, state, records, last seen
slrun npm run admin -- list --state past_due                 # only those in a state: trial, active, past_due, paused or comp
slrun npm run admin -- show owner@farm.example               # everything about one account
slrun npm run admin -- comp owner@farm.example farm          # the farm plan with nothing to pay
slrun npm run admin -- comp owner@farm.example farm --cap 40000   # with a cap of its own, 1 or more
slrun npm run admin -- uncomp owner@farm.example             # takes that away
slrun npm run admin -- pause owner@farm.example              # paused: nothing in it can be changed
slrun npm run admin -- restore owner@farm.example            # a paused account is open again
slrun npm run admin -- recount owner@farm.example            # counts its records afresh; `recount --all` does every account
slrun npm run admin -- mail                                  # mail given up in the last 30 days
slrun npm run admin -- mail-test you@yourdomain.example      # one test mail through the mail server; with no SMTP_URL it says it was only printed to the log
slrun npm run admin -- check                                 # whether this server may serve real people
```

`add-account` is the way to make an account while sign-up is closed. It makes the account and its owner as a finished, verified sign-up would (a 30-day trial, the starter plan's cap), with no password, and prints a link to choose one; the link works for an hour and once, as the forgotten-password link does. With `SMTP_URL` set it also queues the letter the forgotten-password flow sends, and says so; without it, it says `No letter was sent` and the printed link is all there is. It refuses an address that already has an account, a word that is not an address and an empty name, and writes nothing then. `password-link <email>` makes a fresh link by the same mechanism for any person who has an account, whether or not they have a password yet, prints it, and queues the same letter when `SMTP_URL` is set; their older links stop working. `--comp` gives the account the operation plan, a plan given by Tabulary, so no trial ends on it; `comp <account> <plan>` changes that later.

A plan is one of `starter`, `farm`, `operation`. A paused account stays paused until you run `restore`; a payment does not reopen it. `npm run admin -- restore` is about a paused account and is not the backup's restore (`scripts/restore.sh`, section 6).

### Deleting an account on request

1. Check that the request comes from the owner's address, and run `slrun npm run admin -- show <account>` for its plan and state.
2. Delete it. You do not take a backup first: the command pauses the account so nothing can be written to it, backs it up whole, and only then deletes it.

   ```
   slrun npm run admin -- delete-account owner@farm.example --yes "<the account's name, exactly>" --backup-to /var/backups/tabulary-deleted
   ```

   The name must match exactly. The folder is resolved from where you typed the command; give an absolute one, outside the account's own files. Without `--yes "<name>"` or without `--backup-to` it deletes nothing and says so (`Type the account's name exactly to delete it` or `A backup is made first: add --backup-to <folder>`). The backup is written at `/var/backups/tabulary-deleted/<account id>/<stamp>/`, and holds the account's data, including its people's password hashes, so keep that folder closed to others.

   On success it ends with `<name> is backed up to <folder>/<account id>/<stamp>, and deleted: its records, its people and its files.` and then `Stop its plan at the payment provider: customer <id>, subscription <id>.`, or `Payment details were being added to it: look at the payment provider for checkout <id>, end it if it is open and stop any plan it made.` (a payment page was left open; both lines when it also had a plan), or `It had no plan at the payment provider.` when it had neither.

3. If it stops halfway, the account is left **paused** and the line says so: `<name> is left paused: restore it with "restore <account id>".` That happens when the backup could not be made, when the backup lists files that were not found in `FILES_DIR` (check that `FILES_DIR` is the server's; the backup is kept and the line names it), and when the database refused the delete (nothing was changed). Put it right and run the command again, or open the account again with:

   ```
   slrun npm run admin -- restore <account id>
   ```

   One failure is different: `<name> is deleted from the database and backed up to <folder>, but its files could not be removed from <path>: <reason>. Remove that folder by hand.` The account is gone and the backup is whole; remove the named folder yourself.
4. If the account was paying, stop its subscription in Stripe's dashboard (Customers, the customer, the subscription, Cancel), using the customer and subscription ids the command printed. Tabulary does not do it for you.
5. Decide how long to keep the backup in `/var/backups/tabulary-deleted`, and say so in your privacy text. Nothing removes it.

## 9. What is provided and not proven

Provided, kept to the code and documentation, and not run:

- `Dockerfile` and `compose.prod.yml` have not been built. The Dockerfile copies files that exist and runs only this repository's scripts, and the compose file parses as YAML; that is all that was checked. They give a Node 24 image with the PostgreSQL 16 client tools, `postgres:16`, the server published on `127.0.0.1:3000`, and two volumes (the database, the files). The compose file has no folder for backups and no nightly job: under Docker, backups are yours to arrange, with `docker compose --env-file /etc/tabulary/env -f compose.prod.yml exec server scripts/backup.sh --all --out <folder>` into a folder you mount. The operator's commands run the same way: `... exec server npm run admin -- list`. The compose file reads its env file from `$TABULARY_ENV` and from `/etc/tabulary/env` when that is not set, so one file serves a Linux server and a Windows folder; `docker compose -f compose.prod.yml config --no-env-resolution` prints the path it will use, and with the file in place and `--env-file` given, `config` checks the whole file. It is named `tabulary` (`name:`), so its volumes are `tabulary_dbdata` and `tabulary_files` whatever the folder is called. `docs/host-on-windows.md` runs the same file from a Windows PC.
- `.github/workflows/ci.yml` has not been run by a CI service. It runs the type checks, the tests and the browser tests on every push and pull request, against a `postgres:16` service with the development credentials and the PostgreSQL 16 client tools, and keeps the Playwright report when a browser test fails. Its first run is its first test, and the versions of the actions it uses are not checked.
- `deploy/Caddyfile` follows Caddy's documentation and has not been run. Each directive is named in a comment with its page. Run `caddy validate` before you trust it, and read the timeouts against your Caddy version: `write_idle` and `read_body_idle` are the stalled-transfer limits, and a Caddy that does not know them refuses the file.

Checked: the three units pass `systemd-analyze verify` (the only complaints were the paths that did not exist on the machine it ran on), and the backup, the restore into a second database, the restore of a deleted account, `delete-account`, `list`, `show` and `check` were run against a database owned by an ordinary role, as section 3 sets one up. Not run on a fresh machine: the package installs, `useradd`, `ufw`, the units starting and Caddy. Expect to correct a path or a package name.

## 10. Before you open sign-up: what only you have

Nothing here is in the repository, and nothing in it is invented. Each item says where it goes and what shows it works. `slrun npm run admin -- check` ending `Ready.` is the last test of all of them; sign-up stays closed while the legal text or the support address is open.

- **The host and the domain.** Rent the machine, point the domain's `A` record at it, and put `https://<domain>` in `PUBLIC_URL` and in `deploy/Caddyfile`. Works when `curl -fsS https://<domain>/api/health` prints `{"ok":true}` with a certificate your browser accepts.
- **The mail provider.** Its SMTP address and sign-in go in `SMTP_URL` (as `smtp://user:password@host:587`, user and password percent-encoded) and the address mail is sent from in `MAIL_FROM`, which must be an address at your own domain; set up the provider's sender checks (SPF and DKIM) for that domain as the provider describes. Works when `slrun npm run admin -- mail-test <your address>` prints `Sent.` (without `SMTP_URL` it exits 1 with `The test mail was only printed to the server's log`, because nothing was sent) and the mail arrives in your inbox, not the spam folder, and `check` says `The mail server takes a sign-in.`
- **The legal text.** The terms and the privacy notice are two files, `shared/legal/terms.txt` and `shared/legal/privacy.txt`, and both are placeholders that begin with the line `TO COME`. Replace each file's contents with the text, using `# Heading` lines for headings and a blank line between paragraphs; a file that still begins with `TO COME` counts as not written. The text is the promise you make to the people who sign up, so it is yours to write or have written. Then `npm run build -w web` and restart (section 7). Works when `check` no longer says the terms or the privacy notice are still to come, the journal has no `Sign-up is closed:` line, and `https://<domain>/terms` and `/privacy` show the text.
- **The support address.** `SUPPORT_EMAIL` in `shared/src/site.ts` is `support@tabulary.example`, which is not an address. Put a mailbox you read there, build and restart. Works when `check` stops saying the support address is still the example one, and a mail sent to it reaches you.
- **The plan names, caps and prices.** The names, record caps and prices in `PLANS` in `shared/src/plans.ts` are placeholders. Confirm or change every one before you open sign-up: the public pricing page and the app's account page show them, and they are the only place they are written. Rebuild and restart after a change. Works when `https://<domain>/pricing` shows what you mean to charge.
- **The Stripe account and its keys.**
  1. In Stripe, make one recurring monthly price for each plan, in the amount `PLANS` says, and put the three ids in `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_FARM` and `STRIPE_PRICE_OPERATION`. Stripe charges the amount on its price and the site says the amount in `PLANS`; nothing in Tabulary compares them, so check by eye that they agree.
  2. Put the live secret key in `STRIPE_SECRET_KEY`. The server refuses a test key. To rehearse with test keys, run a second copy with `TABULARY_DEV=1`, which the production check does not look at, on a database of its own. Such a copy opens the development routes (anyone who can reach it can set an account's cap or the end of its trial, and read the mail it would have sent) and opens sign-up: keep it on this machine (`HOST=127.0.0.1`) or on a machine that is not on the internet, and put only test data in it. Give Tabulary a Stripe account of its own, or at least its own webhook endpoint and prices: an account shared with another product sends Tabulary that product's subscriptions.
  3. Make a webhook endpoint at `https://<domain>/api/billing/events` for these events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid` and `invoice.payment_failed`. Put its signing secret in `STRIPE_WEBHOOK_SECRET`.
  4. Save the customer portal's settings in Stripe's dashboard; Stripe does not open a portal for an account that has not. The settings that matter (the three prices as the catalog, a plan stopped at the end of its period, `trial_update_behavior` set to `continue_trial`, and cards only) are in `docs/launch-checklist.md`, section 1. Without `continue_trial`, a change of plan in the trial is charged at once, against the account page's `You will not be charged before then.`
  5. Restart the server.

  Works when `check` says `Every plan has a price configured.`, Stripe's dashboard shows deliveries to the endpoint answered with 2xx, and an account (yours) can add payment details on its account page, is `active` afterward in `slrun npm run admin -- show <account>`, and can open the portal. `check` sends nothing to Stripe, so it proves the settings are present and not that they are right; the payment through the page is the proof. Cancel and refund your own test payment in Stripe afterward.
