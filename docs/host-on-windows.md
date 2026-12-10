# Host Tabulary on your own Windows PC

This guide puts Tabulary on a Windows PC you own, where you and a few testers reach it from anywhere over https, with no port opened on your router. It takes an evening. When you later have a Linux server, the last part of this guide moves everything there.

How it fits together: Tabulary and its database run in Docker on your PC and listen on this PC only (`http://localhost:3000`). A tunnel program on the same PC connects out to Tailscale or Cloudflare, and they hand people an https address that leads back to that port. Nothing connects in to your PC, and the server's own port is never open to the network.

What you should know before you start:

- The PC has to be on, awake, and signed in for Tabulary to be there. Section 12 covers restarts and sleep.
- Sign-up stays closed. Only people you make accounts for, or invite, can use it. That is deliberate (section 13).
- Payments are a stand-in: nobody is charged, and nothing is connected to a payment provider. A mail provider is optional: without one, letters (a password link, an invitation) are written to Tabulary's log and you copy the link from there.
- Everything you type here is typed in Windows PowerShell. Open it from the Start menu. This guide was written for Windows PowerShell 5.1, the one that comes with Windows 10 and 11.

## 1. Install Docker Desktop

Docker's installation page for Windows lists what it needs: Windows 10 64-bit (Enterprise, Pro or Education, 22H2) or Windows 11 64-bit (Enterprise, Pro or Education, 23H2) or newer, WSL 2.1.5 or later, hardware virtualization turned on in the BIOS/UEFI, and 8 GB of RAM. Server editions are not supported. Windows Home is not in that list of editions, but the same page says Windows Home and Education "only allow you to run Linux containers", which is what Tabulary uses; check Docker's page for your edition before you rely on it.

1. Download Docker Desktop from the page named in "Pages this guide rests on" below and run the installer. On the Configuration page keep **WSL 2** selected (the default). The per-user install needs no administrator rights.
2. Docker Desktop does not start by itself after installing. Start it from the Start menu and accept its terms.
3. Open its settings, **General**, and turn on **Start Docker Desktop when you sign in to your computer**. It is off by default. Without it Tabulary is gone after every restart until you open Docker Desktop yourself.
4. Wait until Docker Desktop says the engine is running, then check in PowerShell:

   ```
   docker version
   docker compose version
   ```

   Both must print versions without an error.

## 2. Get the code

Either clone it (this keeps the scripts free of the "downloaded from the internet" mark Windows puts on a zip's files):

```
git clone <the address of your Tabulary repository> $HOME\Tabulary\code
```

or unzip it into `$HOME\Tabulary\code`. Then, in PowerShell:

```
cd $HOME\Tabulary\code\deploy\windows
Get-ChildItem . | Unblock-File
Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
```

The last line lets your own user run the scripts in this folder. Windows refuses unsigned scripts until it is given.

Your settings file (section 4) lives in `$HOME\Tabulary\`, outside the code folder, so replacing the code with a newer copy never touches it. The data is in Docker volumes named `tabulary_dbdata` and `tabulary_files`: they keep their names whatever the code folder is called.

Every command from here on is run from `deploy\windows` inside the code folder.

## 3. Choose the tunnel, and turn it on first

The tunnel's https address goes into the settings file as `PUBLIC_URL`, and every link Tabulary writes starts with it. So turn the tunnel on before you start Tabulary. It does not matter that nothing is listening on port 3000 yet.

Choose one. Tailscale Funnel needs no domain name. Cloudflare Tunnel needs a domain whose DNS is on Cloudflare.

### 3A. Tailscale Funnel (no domain)

What the documentation says, and where it says nothing:

- Funnel gives a service on your PC a public address of the form `<machine name>.<your tailnet name>.ts.net`. Funnel can only use names in your tailnet's own domain. The documentation does not promise the name stays the same; it is built from your PC's machine name and your tailnet's name, so renaming the PC changes it.
- Requirements: Tailscale v1.38.3 or later, MagicDNS and HTTPS turned on for your tailnet (both on by default for a new tailnet), and Funnel allowed in your tailnet's access controls. Only an Owner, Admin or Network admin can allow it.
- Allowed ports: 443, 8443 and 10000. It only works over TLS.
- "Traffic sent over a Funnel is subject to non-configurable bandwidth limits." The numbers are not found in the documentation. Whether Funnel is meant only for light use is not found in the documentation either; the page calls it a beta. For you and a few testers that is the right scale; do not plan on more.
- Tailscale's relay servers do not decrypt the traffic. The Tailscale program on your PC ends the TLS connection and passes the plain request to the port you named.

Steps:

1. Make a Tailscale account, install Tailscale for Windows (Windows 10 or later), and sign in. In the Tailscale admin console, open the **DNS** page and check that MagicDNS and HTTPS certificates are on.
2. Allow Funnel for your tailnet: in the admin console's **Access controls** page, expand the Funnel section and select **Add Funnel to policy**. (Running `tailscale funnel` for the first time also opens a page that offers to do this.)
3. Make Tailscale keep running when you are signed out or the PC restarts: right-click the Tailscale icon in the tray, choose **Preferences**, then **Run unattended**, and answer Yes. Without it, signing out or restarting disconnects Tailscale until you sign in again. The documentation does not say what sleep does; section 12 turns sleep off.
4. Open a new PowerShell window and turn Funnel on for the Tabulary port:

   ```
   tailscale funnel --bg 3000
   ```

   If PowerShell says `tailscale` is not recognized: where Tailscale puts its command on Windows is not found in the documentation pages this guide read. It is normally in `C:\Program Files\Tailscale\`; run it from there.

   `--bg` keeps Funnel running in the background; the documentation says it then resumes automatically after a reboot, and that without `--bg` you must restart it by hand. The answer prints the address and the line `|-- proxy http://127.0.0.1:3000`. That address, `https://<machine>.<tailnet>.ts.net`, is your `PUBLIC_URL`. Write it down with no slash at the end.
5. `tailscale funnel status` lists what is being shared. `tailscale funnel reset` turns all of it off.

**TRUST_PROXY: set it to `1`.** What Tabulary sees of a visitor: the Tailscale documentation pages read for this guide say nothing about the visitor's address or about `X-Forwarded-For`: not found in the documentation. Tailscale's own program source (read on 2026-12-09, not run) shows Serve and Funnel set `X-Forwarded-For` to the connecting client's address, replacing any value the client sent, and set `X-Forwarded-Proto` and `X-Forwarded-Host`; Funnel requests also carry `Tailscale-Funnel-Request: ?1`. Tabulary trusts one proxy and takes the last entry of `X-Forwarded-For` as the visitor, so with `TRUST_PROXY=1` each visitor is counted by their own address. If your version of Tailscale did not send the header, every visitor would look like one address to Tabulary's per-visitor limits (today that is only the limit of 10 sign-ups an hour from one address, which does nothing while sign-up is closed); nothing else in Tabulary is counted by address.

### 3B. Cloudflare Tunnel (you have a domain)

What the documentation says:

- You need a domain on Cloudflare. In the Cloudflare dashboard, **Networking > Tunnels**: create a tunnel, choose Windows, and run the install command shown there. For Windows the command, run in a Command Prompt opened as administrator, is `cloudflared.exe service install <TUNNEL_TOKEN>`. That installs `cloudflared` as a Windows service.
- Then add a route to the tunnel: choose **Published application**, enter a subdomain and select your domain, and for the service URL enter the address and port of your app with its scheme. The documentation's example is `http://localhost:80`. For Tabulary enter `http://127.0.0.1:3000`: Docker publishes the port on `127.0.0.1` only (IPv4), and `localhost` can mean the IPv6 address first. (That reasoning is this guide's, not the documentation's.)
- Whether the service starts by itself when Windows starts is not stated on the pages read ("Run as a service" for Windows is a separate page, written for a locally managed tunnel, which uses a configuration file instead of a token). Check yourself: in the Windows Services list the `Cloudflared agent` service should be Automatic and Running, and `sc start cloudflared` starts it.
- A request body through Cloudflare is limited by plan: 100 MB on the Free and Pro plans, 200 MB on Business. Tabulary's own limit is 25 MB for an upload, so it is the smaller one. Limits on bandwidth through a tunnel are not found in the pages read.

Your `PUBLIC_URL` is `https://<the subdomain>.<your domain>` with no slash at the end.

**TRUST_PROXY: set it to `1`.** What Cloudflare passes, from its documentation (Cloudflare HTTP headers): `CF-Connecting-IP` carries the visitor's address. `X-Forwarded-For`: if the request arrived at Cloudflare with none, Cloudflare sends the visitor's address as its only entry; if it arrived with one, Cloudflare appends the address of the party that connected to it, to the end. So the last entry is always the address that connected to Cloudflare, and anything a visitor wrote themselves comes before it. That is the rule Tabulary applies: one proxy, last entry. Tabulary reads `X-Forwarded-For` and not `CF-Connecting-IP`, and a test in the repository (`server/test/throttle.test.ts`, "behind one proxy the visitor is the address the proxy appended") sends a forged first entry and shows it is ignored. The `cloudflared` program adds no entry to `X-Forwarded-For` (its source, read on 2026-12-09, sets only `X-Forwarded-Host`; the documentation says nothing about it). Do not turn on Cloudflare's **Remove visitor IP headers** managed transform: the documentation says it removes the headers that hold the visitor's address, and then every visitor would look like one address to Tabulary's per-visitor limits (see the end of 3A for what that limit is today).

## 4. Fill in the settings file

1. Make the folder and copy the example into it:

   ```
   New-Item -ItemType Directory -Force $HOME\Tabulary | Out-Null
   Copy-Item .\tabulary.env.example $HOME\Tabulary\tabulary.env
   notepad $HOME\Tabulary\tabulary.env
   ```

2. Make the database password and write it in both places (`POSTGRES_PASSWORD`, and in `DATABASE_URL` after `tabulary:`):

   ```
   $b = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b | ForEach-Object { $_.ToString('x2') }) -join ''
   ```

   It prints 48 letters and digits. Keep them out of anything you share.
3. Put your tunnel address in `PUBLIC_URL`, and keep `TRUST_PROXY=1`, `PAYMENTS=standin` and `CLOSED_TESTING=1` as the file has them. Each line is explained in the file.
4. Save as plain text. If Notepad adds Windows line endings or a byte-order mark, `start.ps1` rewrites the file without them.

The file is read by Docker, not by Tabulary directly. `compose.prod.yml` names it through the variable `TABULARY_ENV`, which the scripts set; its path on a Linux server is `/etc/tabulary/env`, the file's default.

## 5. Start Tabulary

```
.\start.ps1
```

It checks that Docker is running and the settings file is fit, builds the image and starts the database and the server (the first time takes several minutes), waits for the health address, and prints the local address `http://localhost:3000`. If something stands in the way it stops and says what in one sentence. A line in the log that begins `Tabulary will not start:` names each setting to put right.

## 6. Make your own account

Sign-up is closed, so make your account from the command line:

```
.\admin.ps1 add-account "Calaway Farms" ben@example.com --comp
```

(Use your own name and address.) It makes the account and you as its owner, with no password yet, and prints a link to choose one; the link starts with your `PUBLIC_URL`. The link works for one hour, and once. `--comp` puts the account on a plan given by Tabulary (the Operation plan), so no trial ever ends on it. A name with spaces goes in quotes; do not put a quote mark inside a name. The command says whether it also queued a letter: with no mail provider it says `No letter was sent`, and the printed link is all there is. Open the link in your browser, choose a password, and sign in.

The same script runs every operator command: `.\admin.ps1 help` lists them, `.\admin.ps1 list` shows the accounts, `.\admin.ps1 check` says whether anything stands against serving people.

## 7. Look at it

- On this PC: `http://localhost:3000`. (Browsers accept the sign-in cookie on `localhost` over plain http; Mozilla's documentation says the https requirement is ignored for `localhost`. Whether every browser does is not found in the documentation.)
- From outside: open your `PUBLIC_URL` on a phone with wifi off. If it does not load: the tunnel program (section 3) is the first thing to look at, then `.\logs.ps1`.

## 8. A tester

Two ways. Both need you to hand over a link yourself, since there is no mail provider yet.

- **Their own account**: `.\admin.ps1 add-account "Their Farm" their@example.com` (add `--comp` to keep a trial from ever ending on it). Give them the printed link, and give it when they are ready: it works for one hour, and once. If the hour passes before they choose a password, **Forgot password** does nothing for an account that has no password yet, and `add-account` refuses the address because it already has an account. Remove the empty account and make it again: `.\admin.ps1 delete-account their@example.com --yes "Their Farm" --backup-to /tmp/deleted-accounts` (the folder is inside the container), then `add-account` again.
- **A person in your account**: sign in, open `/apps`, and under **People** use **Invite by email**. The invitation letter goes to the log: `.\logs.ps1 -Mail` shows it and you copy the link to them. An invitation link lasts 7 days, and **Send again** beside the person makes a new one. For a tester who will be slow to answer, this is the easier way.

## 9. Where letters go, and adding a mail provider later

With no `SMTP_URL`, each letter Tabulary would send is written to the server's log, starting with a line `[mail] to=<address> subject=<subject>` and then the letter's text. `.\logs.ps1 -Mail` shows only those, and keeps waiting for more (Ctrl+C stops it). Copy the link from the letter.

When you have a mail provider, take the `#` off the `SMTP_URL` and `MAIL_FROM` lines in the settings file (percent-encode the user name and password in `SMTP_URL`, as `docs/deploy.md` section 2 says), run `.\start.ps1` to restart, and check with `.\admin.ps1 mail-test you@your-address`: it says `Sent.` when the provider took it. `.\admin.ps1 check` also signs in to the mail server.

## 10. A nightly backup, and one restore tried on purpose

The backup is a dated folder holding the whole database (a PostgreSQL custom-format dump, made inside the database container) and a copy of the files. It is not the per-account backup `docs/deploy.md` describes: that one leaves out sign-ins and cannot be restored over a live database, so it does not give you a whole server back. Put it on another drive, so one dead disk does not take both.

1. Try one by hand:

   ```
   .\backup.ps1 -To D:\TabularyBackups
   ```

   It prints the folder it wrote and its size. Folders of its own older than 30 days are removed from `D:\TabularyBackups`.
2. Schedule it:

   ```
   .\install-nightly-backup.ps1 -To D:\TabularyBackups -At 02:00
   ```

   This registers the Windows scheduled task `Tabulary nightly backup`, which runs as you while you are signed in, runs a missed backup when the PC wakes, and writes `backup.log` beside your settings file. `Start-ScheduledTask -TaskName "Tabulary nightly backup"` runs it now.
3. Restore once, on purpose, while there is only test data in it:

   ```
   .\restore.ps1 -From D:\TabularyBackups\tabulary-2026-12-09_020000
   ```

   (Use a folder name from your own backups.) It asks you to type `RESTORE`, stops the server, replaces the database and the files with the backup's, starts Tabulary again, and waits for it. Make an account, back up, delete the account's work, restore, and see it return. A backup you never restored is a guess.

## 11. Update

Put the new code in the code folder (`git pull`, or unzip over it), then:

```
.\update.ps1 -BackupTo D:\TabularyBackups
```

It takes a backup first and stops if that fails, rebuilds, restarts, and waits. The new version migrates the database when it starts. Changing the legal text, the plans or the support address needs the same update, because the public pages are written when the web app is built.

To change `PUBLIC_URL` (a domain later, a renamed PC): edit the settings file and run `.\start.ps1`. The server reads it only at start. Every link already sent or printed with the old address stops working, so make new ones.

## 12. Restarts and sleep

- **Sleep stops everything.** A sleeping PC answers nobody. Turn it off while plugged in: Settings, System, Power (the menu names are Windows 11's; they were not checked against Microsoft's documentation), set "put my device to sleep" to Never when plugged in. From PowerShell, `powercfg /change standby-timeout-ac 0` does the same: Microsoft's page for it (see below) says the value is in minutes but does not say what 0 means; Windows reads 0 as never, and the Settings page shows what it was set to. The screen may still turn off.
- **After a restart or sign-in**: Docker Desktop starts when you sign in (section 1) and the Tabulary containers have `restart: unless-stopped`: Docker's documentation says such a container is restarted when the Docker daemon restarts unless you stopped it yourself. What it says about the PC itself rebooting is not found in the documentation, so after the first real restart run `docker compose ls` or open `http://localhost:3000/api/health` and see. Whether Docker Desktop can start before anyone signs in is not found in the documentation; assume you must sign in.
- Tailscale with **Run unattended** (section 3A) and the `cloudflared` service (3B) come back by themselves when Windows starts; check once after a restart.
- Windows Update restarts the PC when it likes. Set its active hours, or expect a gap.
- `.\stop.ps1` stops Tabulary and keeps everything; `.\start.ps1` brings it back.

## 13. What is deliberately not live yet

- **Sign-up is closed to strangers.** A real server keeps it closed until the terms, the privacy notice and the support address are written (`docs/launch-checklist.md`, sections 5 and 8). Nothing here opens it, and `CLOSED_TESTING=1` makes the server refuse to start once it would be open.
- **Payments are a stand-in.** `PAYMENTS=standin` takes no money and talks to no provider; any signed-in person can press through its payment pages. That is only safe because nobody you did not make an account for can sign in. Real payments need a Stripe account and its keys (`docs/launch-checklist.md`, section 1).
- **Mail goes to the log** until you add a mail provider (section 9).
- **The plans' names and figures** are placeholders until you set them (`docs/launch-checklist.md`, section 2).
- The checklist's other items (the domain, the home page's words, checks on real devices) are for when you open Tabulary to the public.

## Moving to your own Linux server later

1. On the PC: `.\backup.ps1 -To D:\TabularyBackups`, then copy the newest dated folder to the server.
2. On the server, follow `docs/deploy.md` as far as the database and the files folder exist (sections 1 to 3). Do not start the server yet, or let it start once so it creates the tables and stop it; a restore goes into an empty database.
3. Restore the dump into the empty database, as the database's owner, and unpack the files into `FILES_DIR`, as the service's user:

   ```
   pg_restore -d "postgres://tabulary@localhost/tabulary" --no-owner --exit-on-error tabulary.dump
   sudo -u tabulary tar -xzf files.tar.gz -C /var/lib/tabulary/files
   ```

   The dump needs `pg_restore` 16.10 or newer. If the database already holds tables, drop and make it again first.
4. Set `/etc/tabulary/env` as `docs/deploy.md` section 3 says (Stripe, mail and `TRUST_PROXY=1` once you leave closed testing; for now the same `CLOSED_TESTING=1` line works there too), start the service, and run `npm run admin -- check` as that guide describes.
5. Point the tunnel or the domain at the new machine: with Tailscale, install it on the server and run `tailscale funnel --bg 3000` there (the address follows the machine's name); with Cloudflare, install the connector on the server, and move the published application's route to it. Keep the same `PUBLIC_URL` and no emailed link breaks. Turn the tunnel on the PC off afterwards, or both will answer.

## What was tested and what was not

Run on a Linux workspace with no Docker daemon and no Windows:

- **The operator command `add-account`** has automated tests next to the other operator tests: the account and its owner are made as a verified sign-up makes them (same rows, same trial, same first plan), the owner can sign in after choosing a password through the link, the link works once and for one hour, `--comp`, each refusal, and that the help lists it.
- **The server given the web app's files** (`WEB_DIR`) and **`CLOSED_TESTING`** have automated tests.
- **A hand run of what the image does**: in a clean copy of the repository, `npm ci`, `npm run build -w web`, then the server started as the image starts it, with no `TABULARY_DEV`, `PAYMENTS=standin`, `CLOSED_TESTING=1`, an https `PUBLIC_URL`, a files folder in `/tmp`, `TRUST_PROXY=1`, against a fresh database. `/api/health` answered, the home page and `/apps` were given by the server, `npm run admin -- check` ended `Ready.`, `add-account` made an account, and its link set a password and signed in.
- **The compose file**: `docker compose config` resolved the env file path for the default and for `TABULARY_ENV`.
- **The database dump and restore**: the exact `pg_dump` custom-format, drop, create and `pg_restore --exit-on-error` calls the scripts make were run against a real PostgreSQL 16 server, and the restored database had the same accounts, users and migrations.
- **The PowerShell scripts** were parsed and then run under PowerShell 7 on Linux, with a stand-in for the `docker` command that did the database and files steps for real: start, stop, backup (folder name, size line, 30-day clean-up, an unfinished folder removed), restore (the `RESTORE` word, refusal of a wrong folder), update, `admin.ps1`'s argument passing, and the `-Mail` filter against a log that held real letters.

Not run, only written:

- **The image build.** Nothing here could build the `Dockerfile` or start a container. The compose file, the `Dockerfile` changes (the scripts made executable) and `.dockerignore` have never been built.
- **Anything in Windows PowerShell 5.1** or on Windows. The scripts avoid syntax that 5.1 lacks, but none was run in 5.1: quoting of arguments with spaces through to Docker, the `--` that `admin.ps1` passes to `npm run admin --`, `Register-ScheduledTask`, and the real file-sharing of `D:\` into a container (`docker compose run -v D:\...:/backup`) are all untried.
- **Docker Desktop's behaviour**: `docker compose cp` with a Windows path, a restart of the PC, the Resource Saver mode, and bind mounts of other drives.
- **Both tunnels.** Neither Tailscale Funnel nor Cloudflare Tunnel was set up; what this guide says of them is what their pages say, plus the two places marked as read from program source.
- **The nightly task**, **a Windows restart**, and **a move to a Linux server** (the PostgreSQL part of the restore was run, nothing else of it).

## Pages this guide rests on

Read on 2026-12-09. The date after each is the one the page itself shows ("last validated" or "last updated"), where it shows one.

- Docker: Install Docker Desktop on Windows, `docs.docker.com/desktop/setup/install/windows-install/` (updated 30 Nov 2026). Docker Desktop settings, `docs.docker.com/desktop/settings-and-maintenance/settings/` (no visible date). Start containers automatically, `docs.docker.com/engine/containers/start-containers-automatically/` (no visible date). Compose interpolation, `docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/` (no visible date).
- Tailscale: Funnel, `tailscale.com/docs/features/tailscale-funnel` (validated 20 Jan 2026). `tailscale funnel` command, `tailscale.com/docs/reference/tailscale-cli/funnel` (validated 26 Jan 2026). Serve, `tailscale.com/docs/features/tailscale-serve` (validated 20 Jan 2026). Share a local development server, `tailscale.com/docs/use-cases/application-testing/share-local-dev-server-with-internet` (validated 18 May 2026). Install on Windows, `tailscale.com/docs/install/windows` (validated 21 Nov 2025). Run unattended, `tailscale.com/docs/how-to/run-unattended` (validated 25 Sep 2026). Tailscale CLI, `tailscale.com/docs/reference/tailscale-cli` (validated 3 Dec 2026). Source: `ipn/ipnlocal/serve.go` in the `tailscale/tailscale` repository, main branch on 2026-12-09, read and not run.
- Cloudflare: Set up Cloudflare Tunnel, `developers.cloudflare.com/tunnel/get-started/` (updated 3 Dec 2026). Run as a service on Windows, `developers.cloudflare.com/tunnel/advanced/local-management/as-a-service/windows/` (updated 11 Sep 2026). Cloudflare HTTP headers, `developers.cloudflare.com/fundamentals/reference/http-headers/` (updated 8 Dec 2026). Error 413, `developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/` (updated 29 Oct 2026). Source: the `cloudflare/cloudflared` repository, commit `ddeb036` of 2026-12-09, read and not run.
- Mozilla: Set-Cookie, `developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie`. Microsoft: Powercfg command-line options, `learn.microsoft.com/en-us/windows-hardware/design/device-experiences/powercfg-command-line-options` (updated 15 Dec 2021).
