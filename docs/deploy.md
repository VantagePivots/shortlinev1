# Running Shortline

This is the one supported way to run Shortline: one Linux machine with systemd, PostgreSQL on the same machine, a reverse proxy in front, and a nightly backup. The commands assume Debian or Ubuntu. Where a step is not proven, section 9 says so.

Run one server process. Several limits (three uploads at once per person, four reads at once per account, file downloads included) are counted in the process's memory, and two processes sharing one files directory cut off each other's unfinished uploads.

## 1. What it needs

- One machine with Node 24 (`node --version` prints `v24.` and a number).
- PostgreSQL 16, the server and its client tools `psql`, `pg_dump` and `pg_restore`. The backup and the restore run the client tools, and a restore refuses a `pg_restore` or `psql` older than 16.10. A distribution's own `postgresql-client` package can be another major version, so install `postgresql-client-16` from the PostgreSQL project's repository (<https://wiki.postgresql.org/wiki/Apt>). `pg_dump --version` should print 16.10 or newer. If the tools are not on the path, set `PG_BIN` (section 2).
- A reverse proxy that terminates TLS (section 4). `deploy/Caddyfile` is one.
- A domain name that points at the machine.
- A directory for attached files on a disk that is backed up, and a second directory for the backups themselves, which must also be copied off the machine (section 6).
- `git`, and a firewall you control.

Things only you have, and where each goes, are in section 10. Read it before you start: the server will not serve real people until they are in place.

## 2. The variables

The server reads these and nothing else. The operator's commands and the backup read the same ones. They go in `/etc/shortline/env`, one `NAME=value` a line, with no quotes and no spaces around the `=`. A comment line starts with `#`. The file is readable by the service's user only. `.env.example` lists the same variables for development; a real server does not use that file.

A real server (anything without `SHORTLINE_DEV=1`) refuses to start unless `PUBLIC_URL` starts with `https://`, `DATABASE_URL` does not still have the development password, `SMTP_URL` is set, `MAIL_FROM` is not an address at an example domain, `PAYMENTS=stripe`, the Stripe key is not a test key, and `TRUST_PROXY=1`. It prints every problem it finds, naming variables and never their values, and exits.

| Variable | What it is for | Secret | Example |
| --- | --- | --- | --- |
| `DATABASE_URL` | The PostgreSQL connection string, with the database user and its password. Required. Percent-encode any character in the password that is not a letter or digit, or make the password hexadecimal. | yes | `postgres://shortline:<48 hex digits>@localhost:5432/shortline` |
| `PORT` | The port the server listens on. It listens on every address of the machine, so the firewall is what closes it (section 4). | no | `3000` (the default) |
| `PUBLIC_URL` | Where people reach the web app. Emailed links and the payment provider's return addresses start with it. Required, and `https://` on a real server. | no | `https://shortline.example.com` |
| `SHORTLINE_DEV` | Development only: turns on the development routes, the stand-in payment provider and cookies without `Secure`. Never set it on a real server. | no | not set |
| `STATEMENT_TIMEOUT_MS` | The longest one database statement may run, in milliseconds, 1000 to 120000. | no | `15000` (the default) |
| `FILES_DIR` | The folder where attached files are kept. Required. It is the one folder the service may write to, and the backup reads it. | no | `/var/lib/shortline/files` |
| `ACCOUNT_FILE_QUOTA_BYTES` | The most bytes of files one account may hold. The same number for every account. | no | `5368709120` (5 GB, the default) |
| `SMTP_URL` | Where mail is handed over. `smtp://` starts in the clear and is upgraded with STARTTLS (port 587 unless given); `smtps://` is TLS from the first byte (465). Required on a real server. Percent-encode the user name and password. | yes | `smtp://user:password@smtp.provider.example:587` |
| `MAIL_FROM` | The address every mail is from. Required when `SMTP_URL` is set. | no | `hello@<your domain>` |
| `PAYMENTS` | Which payment provider is used. `stripe` on a real server; `standin` takes no payment and is for development. Required unless `SHORTLINE_DEV=1`. | no | `stripe` |
| `STRIPE_SECRET_KEY` | Stripe's secret API key. Required with `PAYMENTS=stripe`. The server refuses a test key. | yes | `<the live secret key from Stripe>` |
| `STRIPE_WEBHOOK_SECRET` | The signing secret of the webhook endpoint you create in Stripe (section 10). Must start `whsec_`. Required with `PAYMENTS=stripe`. | yes | `whsec_<from Stripe>` |
| `STRIPE_PRICE_STARTER` | The id of the Stripe price for the starter plan. Required with `PAYMENTS=stripe`. | no | `price_<from Stripe>` |
| `STRIPE_PRICE_FARM` | The id of the Stripe price for the farm plan. Required with `PAYMENTS=stripe`. | no | `price_<from Stripe>` |
| `STRIPE_PRICE_OPERATION` | The id of the Stripe price for the operation plan. Required with `PAYMENTS=stripe`. | no | `price_<from Stripe>` |
| `TRUST_PROXY` | Set to `1` when the server runs behind a reverse proxy, so each visitor is counted by their own address. Required on a real server. | no | `1` |
| `PG_BIN` | The folder where `pg_dump`, `pg_restore` and `psql` are, when they are not on the path. | no | `/usr/lib/postgresql/16/bin` |

The operator's commands and the backup load the server's configuration, so they need the same environment as the server: `DATABASE_URL`, `PUBLIC_URL`, `FILES_DIR` and `PAYMENTS`, and with `PAYMENTS=stripe` also the three `STRIPE_PRICE_` variables, `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. Add `SMTP_URL` and `MAIL_FROM` for `mail-test` and `check` to reach the mail server. A command run without them stops and names what is missing. Every command in this guide is run through the helper defined in section 3, which gives it that environment.

## 3. First start

1. Make the service's user and the folders it uses.

   ```
   sudo useradd --system --user-group --create-home --shell /usr/sbin/nologin shortline
   sudo install -d -o shortline -g shortline -m 750 /var/lib/shortline/files /var/backups/shortline /var/backups/shortline-deleted
   ```

2. Get the code and give it to that user. Use the address of your own repository.

   ```
   sudo git clone <your repository's address> /opt/shortline
   sudo chown -R shortline:shortline /opt/shortline
   ```

3. Make the database and its user. Type the user's password when asked; make it with `openssl rand -hex 24`.

   ```
   sudo -u postgres createuser --pwprompt shortline
   sudo -u postgres createdb -E UTF8 -O shortline shortline
   ```

   The user is an ordinary one that owns its database; it needs nothing more, for the server, the backup or a restore. Shortline needs a UTF8 database and the server refuses to start on any other. If `createdb` complains that template1 has another encoding, add `-T template0 --locale=en_US.UTF-8`.

   Check it: `psql "postgres://shortline@localhost/shortline" -c "select 1"` asks for the password and prints one row. If it is refused, PostgreSQL is not accepting password logins on `127.0.0.1`; see `pg_hba.conf`.

4. Write the environment file, section 2, readable by the service's user only.

   ```
   sudo install -m 600 -o shortline -g shortline /dev/null /etc/shortline/env
   sudoedit /etc/shortline/env
   ```

   (If `/etc/shortline` does not exist, `sudo mkdir /etc/shortline` first.) A real server's file looks like this, with your values:

   ```
   DATABASE_URL=postgres://shortline:<password>@localhost:5432/shortline
   PUBLIC_URL=https://<your domain>
   FILES_DIR=/var/lib/shortline/files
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
   cd /opt/shortline
   sudo -u shortline npm ci
   sudo -u shortline npm run build -w web
   ```

   Always `npm ci` as it is written: do not add `--omit=dev` and do not set `NODE_ENV=production`. The server starts through `tsx` and the web app builds with Vite, and both are development dependencies. The build ends with `built in` and a time, and `web/dist/` then holds `app.html`, `index.html`, `robots.txt` and the folders `pricing`, `terms`, `privacy` and `assets`. The public pages are written at this build from the legal text, the plans and the support address as they are then, which is why a change to any of them needs the build again (section 7).

6. Put the units in place. Check first that `command -v npm` prints `/usr/bin/npm`; if it prints another path, change the `ExecStart=` line of `deploy/shortline.service` to that path.

   ```
   sudo cp deploy/shortline.service deploy/shortline-backup.service deploy/shortline-backup.timer /etc/systemd/system/
   sudo systemctl daemon-reload
   ```

7. Define the helper that runs a command with the server's environment, as the service's user, in the repository. Every command below that starts `slrun` uses it. Put the line in your shell's startup file to keep it.

   ```
   slrun() { sudo -u shortline sh -c 'set -a; . /etc/shortline/env; cd /opt/shortline && exec "$@"' slrun "$@"; }
   ```

8. Ask whether this server may serve real people.

   ```
   slrun npm run admin -- check
   ```

   It prints one line for each thing that stands against it, starting `Against it:`, then the things that are fine, and ends `Ready.` with exit code 0 only when nothing stands against it. Otherwise it ends `Not ready: <n> things stand against serving real people.` and exits 1. Put each right and run it again until it says `Ready.` Nothing is sent to the payment provider; it does connect to the mail server and sign in. The lines that start `Against it: Sign-up would be closed` name the legal text and the support address (section 10); the server starts without them but nobody new can sign up until they are done. A database that was never migrated does not show in `check`; step 9 does that.

9. Start the server.

   ```
   sudo systemctl enable --now shortline
   ```

   The server runs its own migrations when it starts, under a lock, so a database that was never migrated is migrated by starting the server once. Until then the operator's commands answer `That did not work: relation "core.accounts" does not exist` and nothing else works. Check:

   ```
   systemctl status shortline
   journalctl -u shortline -n 20
   curl -fsS http://localhost:3000/api/health
   ```

   `status` says `active (running)`, the journal has a line with `Server listening at`, and `curl` prints `{"ok":true}`. If the server will not start, the journal has `Shortline will not start:` and a line for each problem, and systemd tries again every five seconds; fix the file and `sudo systemctl restart shortline`.

   If the legal text is still to come, the journal also has `Sign-up is closed:` and the reason. Everyone who has an account is served; nobody new can sign up.

Then set up the proxy (section 4) and the backups (section 6).

## 4. The proxy

Shortline is two things behind one address: the files in `web/dist`, and the server on its port for everything under `/api/`. The proxy must:

- serve `web/dist`: the file when there is one, a folder's `index.html`, and `app.html` for any other address (the app draws its own screens, such as `/apps` and `/account`);
- pass `/api/` to the server on its port, `localhost:3000` unless you set `PORT`. The route `/api/billing/events` is the payment provider's and is passed like any other;
- pass request bodies of 25 MB for an upload (with its preview) and 20 MB for an import;
- not hold a request body back until it is whole: the server refuses a file that is too large or not allowed as soon as it sees the start, and the upload's progress means nothing if the proxy has read it all first;
- let a request last 30 minutes;
- pass the response header `X-File-Size`, and not hold an export's answer back until it is whole: the page saves no export whose size does not match that header;
- end a download that has stalled, with a limit on the time the proxy waits to send;
- set `X-Forwarded-For`: the proxy appends the client's address to `X-Forwarded-For`, and the server (with `TRUST_PROXY=1`) takes the last entry as the visitor, from one proxy and no more.

The server's own port must be closed to everything but the proxy. The sign-up limit, 10 an hour from one network address, depends on that header; a visitor who can reach the port directly can write the header himself and sign up as often as he likes. The server listens on every address of the machine, so close the port in the firewall:

```
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

Port 3000 is not in that list. Check it from another machine: `curl -m 5 http://<the machine's address>:3000/api/health` must fail to connect. (Docker's published ports bypass `ufw`; `compose.prod.yml` publishes only on `127.0.0.1` for that reason.)

`deploy/Caddyfile` does all of this for Caddy. Each directive in it is named in a comment with the Caddy page it comes from. It was written to that documentation and not run (section 9). To use it:

1. Install Caddy from its own repository (<https://caddyserver.com/docs/install>).
2. `sudo cp /opt/shortline/deploy/Caddyfile /etc/caddy/Caddyfile`, and put your domain where it says `shortline.example.com`. Caddy then gets and renews its certificate by itself, which needs ports 80 and 443 open and the domain pointing at the machine.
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

The server writes to its standard output and the service keeps it in the journal: `journalctl -u shortline`. Each request is two JSON lines: `incoming request` on arrival, and `request completed` with the answer's `statusCode` and `responseTime`. Besides those, a line is written for every mail given up, every record count corrected and every request the payment provider refused. A line with `"level":50` is an error and `"level":40` a warning.

After a bad day:

```
journalctl -u shortline --since yesterday | grep -E '"level":(50|60)'
journalctl -u shortline --since yesterday | grep -E 'mail given up|record count corrected|payment provider'
```

- `mail given up`: a mail failed for good (a refused address, or retries used up). `slrun npm run admin -- mail` lists the last 30 days with the reason each gave. Several in a row means the mail provider, `SMTP_URL` or `MAIL_FROM` is wrong; `slrun npm run admin -- mail-test <your address>` tells you which.
- `record count corrected`: the count an account is held to disagreed with what was counted, and was put right. The line gives both numbers. Once in a while is expected after a crash; the same account again and again is a fault to look into. `slrun npm run admin -- recount <account>` counts it afresh.
- `the payment provider refused a request`: Stripe answered a call with an error. The line has the call, the status, Stripe's `type` and `code`, and `requestId`, which you can look up in Stripe's dashboard under Developers, Logs. A secret is never written to the log.
- `a delivery from the payment provider could not be applied and was given up`: a Stripe event was not applied for a day. The line has its `eventId` and `type`; Stripe's dashboard shows the delivery.
- `Database connection error`: PostgreSQL dropped a connection. `curl -fsS http://localhost:3000/api/health` answers `503` while the database cannot be reached, and `{"ok":true}` when it can. Watch that address from outside the machine as your check that the site is up.

journald drops its oldest lines when it reaches its size limit. If you want a longer history, set `SystemMaxUse=` in `/etc/systemd/journald.conf`.

## 6. Backups

The timer runs `scripts/backup.sh --all --out /var/backups/shortline` every night at 03:15 (the machine's time) and keeps 14 days of each account. Start it:

```
sudo systemctl enable --now shortline-backup.timer
systemctl list-timers shortline-backup.timer
sudo systemctl start shortline-backup.service
journalctl -u shortline-backup -n 30
```

`list-timers` shows the next run at 03:15. The manual run prints a line for each table of each account and ends `Made <n> backups in /var/backups/shortline; none failed.` (`Made 0 backups` before anyone has signed up.) The service exits with a failure when any account's backup failed, so `systemctl --failed` shows a bad night; the journal says which account.

Each account's backup is a folder, `/var/backups/shortline/<account id>/<stamp>/`, with its records, its files and a manifest holding a checksum of every part. A backup that cannot be read back is not kept. An account's newest backup is never removed, even when it is older than 14 days, so a deleted account keeps its last one until you remove it. To change the 14 days, add `--keep-days <n>` to the timer's service file.

What is not in a backup: sign-ins, emailed links (verification, invitation and password reset), mail waiting to be sent, imports in progress, failed sign-in and request counts, and the payment provider's stored deliveries. A restored account's people sign in afresh with the password they had, and any invitation or reset link that was waiting has to be sent again.

**A copy of `/var/backups/shortline` must leave the machine.** A backup on the disk that died is no backup. Use your host's snapshot of the disk, or a copy you set up yourself, for example `rsync -a /var/backups/shortline/ <user>@<other machine>:shortline-backups/` from a nightly job at about 04:30. Check that a copy arrives and that you can restore from the copy, not only from the original. The folder is owned by the service's user and closed to others; give the account that copies it read access.

### Looking at one account from a backup

A restore goes into a database that already has Shortline's tables in it. It never overwrites: an account that is already there, or a person whose address is already used there, refuses the restore and nothing is written.

1. Make a scratch database and migrate it by starting the server on it once, on another port with a files folder of its own. Stop it with Ctrl-C when the journal line `Server listening at` has appeared.

   ```
   sudo -u postgres createdb -E UTF8 -O shortline shortline_scratch
   sudo -u shortline mkdir -p /var/tmp/shortline-scratch-files
   slrun sh -c 'DATABASE_URL="${DATABASE_URL%/*}/shortline_scratch" PORT=3001 FILES_DIR=/var/tmp/shortline-scratch-files npm run start -w server'
   ```

2. Restore the backup into it. `--to` takes the database's name (on the server `DATABASE_URL` names) or a URL without a password in it; the password stays in the environment.

   ```
   slrun scripts/restore.sh --from /var/backups/shortline/<account id>/<stamp> --to shortline_scratch --files-dir /var/tmp/shortline-scratch-files
   ```

   It prints a line for each table and ends `Restored "<account name>" (<account id>) into shortline_scratch, its files into /var/tmp/shortline-scratch-files.` The restore is one transaction: it all goes in or none of it does. It refuses a backup that was cut short or changed, and a `pg_restore` or `psql` older than 16.10.

3. Look at it: `sudo -u postgres psql shortline_scratch -c "select name from core.accounts"`, and `\dn` for the account's schema, `acct_<hex>`. To see it as the owner would, run the server on the scratch database and sign in there, as in step 1 but left running.

4. Drop it when you are done: `sudo -u postgres dropdb shortline_scratch`, and remove `/var/tmp/shortline-scratch-files`.

### Putting a deleted account back

Restore the account's backup into the live database. It works because the account is no longer there. The server can stay running.

```
slrun scripts/restore.sh --from /var/backups/shortline-deleted/<account id>/<stamp> --to shortline --files-dir /var/lib/shortline/files
slrun npm run admin -- show <account id>
```

The account comes back as it was when it was backed up, including its plan and its state. Its subscription at the payment provider is not restored: if it was cancelled there, the account has to add payment details again; compare `show` with what Stripe says.

### Losing the machine

On a new machine do sections 1 and 3, through step 9 (which migrates an empty database), then restore each account's newest backup into `shortline` with `scripts/restore.sh --from <folder> --to shortline --files-dir /var/lib/shortline/files`, one command a folder. Then `slrun npm run admin -- list` shows them.

## 7. Updating

Take a backup first, so a bad update can be undone:

```
sudo systemctl start shortline-backup.service
journalctl -u shortline-backup -n 3
```

Then, in `/opt/shortline`:

```
sudo -u shortline git pull
sudo -u shortline npm ci
sudo -u shortline npm run build -w web
sudo systemctl restart shortline
journalctl -u shortline -n 20
```

The server stops taking requests, lets those running finish (at most 25 seconds) and exits; the new one migrates under a lock before it listens. `curl -fsS http://localhost:3000/api/health` answers `{"ok":true}` again within a few seconds.

A change to the legal text, to a plan or to the support address needs `npm run build -w web` and a restart: the public pages carry them from the build and the server reads them at start, and if only one has them the site and the server disagree on whether sign-up is open. Keep those edits on a branch of your own so `git pull` merges them with the update.

To go back, find out whether the update added a migration: `git diff --stat <previous commit> HEAD -- server/migrations`. If it printed nothing, the previous commit runs against the same database: `sudo -u shortline git checkout <previous commit>`, `npm ci`, `npm run build -w web`, restart. If it printed a file, the previous commit is not promised to run against the newer database. Go back by making a new database, starting the previous commit on it once (section 6, step 1), restoring every account from the backup you took before the update, and pointing `DATABASE_URL` at it.

## 8. Looking after accounts

An account is named by its id or by its owner's email address. Every command loads the server's configuration, so each is run through `slrun`, which gives it the server's environment. `npm run admin -- help` prints the list below; anything else, or nothing, prints it and exits 1.

```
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

A plan is one of `starter`, `farm`, `operation`. A paused account stays paused until you run `restore`; a payment does not reopen it. `npm run admin -- restore` is about a paused account and is not the backup's restore (`scripts/restore.sh`, section 6).

### Deleting an account on request

1. Check that the request comes from the owner's address, and run `slrun npm run admin -- show <account>` for its plan and state.
2. Delete it. You do not take a backup first: the command pauses the account so nothing can be written to it, backs it up whole, and only then deletes it.

   ```
   slrun npm run admin -- delete-account owner@farm.example --yes "<the account's name, exactly>" --backup-to /var/backups/shortline-deleted
   ```

   The name must match exactly. The folder is resolved from where you typed the command; give an absolute one, outside the account's own files. Without `--yes "<name>"` or without `--backup-to` it deletes nothing and says so (`Type the account's name exactly to delete it` or `A backup is made first: add --backup-to <folder>`). The backup is written at `/var/backups/shortline-deleted/<account id>/<stamp>/`, and holds the account's data, including its people's password hashes, so keep that folder closed to others.

   On success it ends with `<name> is backed up to <folder>/<account id>/<stamp>, and deleted: its records, its people and its files.` and then either `Stop its plan at the payment provider: customer <id>, subscription <id>.` or `It had no plan at the payment provider.`

3. If it stops halfway, the account is left **paused** and the line says so: `<name> is left paused: restore it with "restore <account id>".` That happens when the backup could not be made, when the backup lists files that were not found in `FILES_DIR` (check that `FILES_DIR` is the server's; the backup is kept and the line names it), and when the database refused the delete (nothing was changed). Put it right and run the command again, or open the account again with:

   ```
   slrun npm run admin -- restore <account id>
   ```

   One failure is different: `<name> is deleted from the database and backed up to <folder>, but its files could not be removed from <path>: <reason>. Remove that folder by hand.` The account is gone and the backup is whole; remove the named folder yourself.
4. If the account was paying, stop its subscription in Stripe's dashboard (Customers, the customer, the subscription, Cancel), using the customer and subscription ids the command printed. Shortline does not do it for you.
5. Decide how long to keep the backup in `/var/backups/shortline-deleted`, and say so in your privacy text. Nothing removes it.

## 9. What is provided and not proven

Provided, written against the code and documentation, and not run:

- `Dockerfile` and `compose.prod.yml` were written and not built; there was no Docker daemon where they were written. The Dockerfile copies files that exist and runs only this repository's scripts, and the compose file parses as YAML; that is all that was checked. They give a Node 24 image with the PostgreSQL 16 client tools, `postgres:16`, the server published on `127.0.0.1:3000`, and two volumes (the database, the files). The compose file has no folder for backups and no nightly job: under Docker, backups are yours to arrange, with `docker compose --env-file /etc/shortline/env -f compose.prod.yml exec server scripts/backup.sh --all --out <folder>` into a folder you mount. The operator's commands run the same way: `... exec server npm run admin -- list`.
- `.github/workflows/ci.yml` was written and not run by a CI service. It runs the type checks, the tests and the browser tests on every push and pull request, against a `postgres:16` service with the development credentials and the PostgreSQL 16 client tools, and keeps the Playwright report when a browser test fails. Its first run is its first test, and the versions of the actions it uses are not checked.
- `deploy/Caddyfile` was written to Caddy's documentation and not run. Each directive is named in a comment with its page. Run `caddy validate` before you trust it, and read the timeouts against your Caddy version: `write_idle` and `read_body_idle` are the stalled-transfer limits, and a Caddy that does not know them refuses the file.

Checked: the three units pass `systemd-analyze verify` (the only complaints were the paths that did not exist on the machine it ran on), and the backup, the restore into a second database, the restore of a deleted account, `delete-account`, `list`, `show` and `check` were run against a database owned by an ordinary role, as section 3 sets one up. Not run on a fresh machine: the package installs, `useradd`, `ufw`, the units starting and Caddy. Expect to correct a path or a package name.

## 10. Before you open sign-up: what only you have

Nothing here is in the repository, and nothing in it is invented. Each item says where it goes and what shows it works. `slrun npm run admin -- check` ending `Ready.` is the last test of all of them; sign-up stays closed while the legal text or the support address is open.

- **The host and the domain.** Rent the machine, point the domain's `A` record at it, and put `https://<domain>` in `PUBLIC_URL` and in `deploy/Caddyfile`. Works when `curl -fsS https://<domain>/api/health` prints `{"ok":true}` with a certificate your browser accepts.
- **The mail provider.** Its SMTP address and sign-in go in `SMTP_URL` (as `smtp://user:password@host:587`, user and password percent-encoded) and the address mail is sent from in `MAIL_FROM`, which must be an address at your own domain; set up the provider's sender checks (SPF and DKIM) for that domain as the provider describes. Works when `slrun npm run admin -- mail-test <your address>` prints `Sent.` (without `SMTP_URL` it exits 1 with `The test mail was only printed to the server's log`, because nothing was sent) and the mail arrives in your inbox, not the spam folder, and `check` says `The mail server takes a sign-in.`
- **The legal text.** The terms and the privacy notice are two files, `shared/legal/terms.txt` and `shared/legal/privacy.txt`, and both are placeholders that begin with the line `TO COME`. Replace each file's contents with the text, using `# Heading` lines for headings and a blank line between paragraphs; a file that still begins with `TO COME` counts as not written. The text is the promise you make to the people who sign up, so it is yours to write or have written. Then `npm run build -w web` and restart (section 7). Works when `check` no longer says the terms or the privacy notice are still to come, the journal has no `Sign-up is closed:` line, and `https://<domain>/terms` and `/privacy` show the text.
- **The support address.** `SUPPORT_EMAIL` in `shared/src/site.ts` is `support@shortline.example`, which is not an address. Put a mailbox you read there, build and restart. Works when `check` stops saying the support address is still the example one, and a mail sent to it reaches you.
- **The plan names, caps and prices.** The names, record caps and prices in `PLANS` in `shared/src/plans.ts` are placeholders. Confirm or change every one before you open sign-up: the public pricing page and the app's account page show them, and they are the only place they are written. Rebuild and restart after a change. Works when `https://<domain>/pricing` shows what you mean to charge.
- **The comparison price.** The site sets Shortline beside another product's per-user price, kept with its source and the day it was read (`SEAT_PRICE` in `shared/src/site.ts`). Read the source page again before launch and correct the figure and the day.
- **The Stripe account and its keys.**
  1. In Stripe, make one recurring monthly price for each plan, in the amount `PLANS` says, and put the three ids in `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_FARM` and `STRIPE_PRICE_OPERATION`. Stripe charges the amount on its price and the site says the amount in `PLANS`; nothing in Shortline compares them, so check by eye that they agree.
  2. Put the live secret key in `STRIPE_SECRET_KEY`. The server refuses a test key. To rehearse with test keys, run a second copy with `SHORTLINE_DEV=1`, which the production check does not look at, on a database of its own.
  3. Make a webhook endpoint at `https://<domain>/api/billing/events` for these events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid` and `invoice.payment_failed`. Put its signing secret in `STRIPE_WEBHOOK_SECRET`.
  4. Save the customer portal's settings in Stripe's dashboard; Stripe does not open a portal for an account that has not.
  5. Restart the server.

  Works when `check` says `Every plan has a price configured.`, Stripe's dashboard shows deliveries to the endpoint answered with 2xx, and an account (yours) can add payment details on its account page, is `active` afterward in `slrun npm run admin -- show <account>`, and can open the portal. `check` sends nothing to Stripe, so it proves the settings are present and not that they are right; the payment through the page is the proof. Cancel and refund your own test payment in Stripe afterward.
