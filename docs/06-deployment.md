# Deployment: company network (internal server)

How to run the IT Asset Management System on one server inside the Dizon Farms network, so
staff open it in a browser at an address like `https://itams.dizonfarms.local` and nobody outside
the network can reach it.

The main path below is for **Windows Server**. [Linux](#appendix-linux-server) is at the end.

---

## 1. What the setup looks like

```
 Staff PCs (office LAN / VPN)
        │  HTTPS, port 443 only
        ▼
 ┌──────────────────────────── server ────────────────────────────┐
 │  Node.js  (backend/dist/src/server.js, Windows service "itams") │
 │    ├─ serves the built frontend (one address for everything)    │
 │    └─ /api ──► PostgreSQL 18  (listens on localhost only)       │
 │                                                                 │
 │  Daily backup ──► D:\itams-backups  ──► copy to NAS share       │
 └─────────────────────────────────────────────────────────────────┘
```

Protections built into the app (no setup needed beyond this guide):

| Protection | What it does |
| --- | --- |
| Login on every API | Every endpoint except sign-in and sign-up needs a valid token. |
| Roles on changes | Only Super Admin, IT Administrator, IT Manager and IT Support change inventory. Viewer reads. Procurement sees only purchase requests and RFQs. |
| Safe start-up | In production the server **refuses to start** without HTTPS, with a short `JWT_SECRET`, or with the `postgres` superuser as `DB_USER`. |
| HTTPS + browser headers | HSTS, Content-Security-Policy, no framing, no caching of API answers. |
| Sign-in limits | 10 attempts per 15 minutes per address and email, 5 sign-ups per hour per address. |
| No internal details | Errors are logged on the server; users only see a short message. |
| Audit trail | Every change is logged with the signed-in user; the database rejects any change to or deletion of audit rows (step 4.5). |

---

## 2. Before you start

Ask IT / management for:

- [ ] **A server** on the office network (Windows Server 2019 or later, 4 GB RAM, 2 cores, 50 GB disk is plenty), with a **second disk or a NAS share** for backups.
- [ ] **A DNS name** for it, e.g. `itams.dizonfarms.local`, pointing to the server's fixed IP.
- [ ] **A TLS certificate** for that name from the company certificate authority (Active Directory Certificate Services), as a `.pfx` file with its password. Because the company CA is already trusted by company PCs, browsers show no warning.
- [ ] **The office subnet(s)** that may reach the server, e.g. `192.168.10.0/24`, and the VPN subnet if staff connect from home.

Install on the server:

- [ ] **Node.js 24 LTS** (https://nodejs.org) — default options.
- [ ] **PostgreSQL 18** (EnterpriseDB installer). Set a strong password for `postgres`; keep it in the company password manager. Skip Stack Builder.
- [ ] **Git for Windows** (also gives you `openssl`).
- [ ] **NSSM** (https://nssm.cc) — runs the app as a Windows service. Put `nssm.exe` in `C:\itams\tools\`.

Folders used below:

| Folder | Holds |
| --- | --- |
| `C:\itams\app` | the code (git clone) |
| `C:\itams\certs` | the certificate and private key |
| `C:\itams\logs` | service logs |
| `D:\itams-backups` | daily database backups |

---

## 3. Get the code and build it

Open **PowerShell as Administrator**:

```powershell
New-Item -ItemType Directory -Force C:\itams\app, C:\itams\certs, C:\itams\logs, C:\itams\tools | Out-Null
git clone https://github.com/manuelcalderoniv-bunso/ITAssetManagement.git C:\itams\app
cd C:\itams\app
git checkout main

cd backend
npm ci
npm run build                      # creates backend\dist

cd ..\frontend\frontend-ui
npm ci
npm run build                      # creates frontend\frontend-ui\dist
```

---

## 4. Database

### 4.1 Keep PostgreSQL on the server only

Edit `C:\Program Files\PostgreSQL\18\data\postgresql.conf`:

```
listen_addresses = 'localhost'
password_encryption = scram-sha-256
```

In `pg_hba.conf` in the same folder, keep only local connections with passwords (remove any `0.0.0.0/0` or `trust` lines):

```
# TYPE  DATABASE  USER  ADDRESS        METHOD
host    all       all   127.0.0.1/32   scram-sha-256
host    all       all   ::1/128        scram-sha-256
```

Restart the service: `Restart-Service postgresql-x64-18`.

### 4.2 Create the database and the two users

Generate two long passwords first (one per user) and store them in the password manager:

```powershell
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
```

Then, in `psql -U postgres`:

```sql
CREATE DATABASE "IT_Asset_Management";

-- The application: reads and writes data, nothing else.
CREATE ROLE itasset_user LOGIN PASSWORD 'PASTE-APP-PASSWORD';

-- Backups: reads everything, changes nothing.
CREATE ROLE itasset_backup LOGIN PASSWORD 'PASTE-BACKUP-PASSWORD';
GRANT pg_read_all_data TO itasset_backup;
GRANT CONNECT ON DATABASE "IT_Asset_Management" TO itasset_backup;
```

### 4.3 Bring over the current data

The database on the development PC is the only complete copy of the schema: some tables
(`purchase_requests`, the spare tables, licences, storage) were created by hand and are not all in
the migrations yet. So production starts as a copy of it.

On the **development PC** (take a fresh dump, not an old `db-backup*.sql` file):

```powershell
pg_dump -U postgres -d IT_Asset_Management -Fc -f itams_initial.dump
```

Copy `itams_initial.dump` to the server (company share or USB; delete it from the share afterwards:
it contains every user's password hash). On the **server**:

```powershell
cd "C:\Program Files\PostgreSQL\18\bin"
.\pg_restore.exe -U postgres -d IT_Asset_Management --no-owner itams_initial.dump
```

### 4.4 Run the migrations (as admin)

The app user cannot create tables (on purpose), so migrations run with the admin account. The
values typed in the shell take priority over `.env`:

```powershell
cd C:\itams\app\backend
$env:NODE_ENV = "production"; $env:DB_HOST = "localhost"; $env:DB_NAME = "IT_Asset_Management"
$env:DB_USER = "postgres"; $env:DB_PASSWORD = Read-Host "postgres password"
npm run migrate
Remove-Item Env:DB_PASSWORD, Env:DB_USER
```

On a database that already has the asset table, the first migration skips itself.

### 4.5 Lock down the database

```powershell
cd C:\itams\app
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -U postgres -d IT_Asset_Management -f database\production-hardening.sql
```

This makes `audit_logs` append-only for everyone (even `postgres` cannot update, delete or truncate
it), gives `itasset_user` only read/write on data, and stops anyone else from creating tables.
Safe to run again after every update.

### 4.6 Clean up accounts copied from development

The copied `users` table may contain demo or test accounts (e.g. `@dizonfarms.example`). Deactivate
every account that is not a real person who should have access:

```sql
SELECT id, full_name, email, role, is_active FROM users ORDER BY id;
UPDATE users SET is_active = false WHERE email LIKE '%@dizonfarms.example';
```

---

## 5. Certificate

Convert the `.pfx` from IT into the two files Node.js reads (Git Bash or PowerShell with Git's `openssl`):

```powershell
cd C:\itams\certs
openssl pkcs12 -in itams.pfx -nokeys  -out itams.crt     # certificate + chain
openssl pkcs12 -in itams.pfx -nocerts -nodes -out itams.key
Remove-Item itams.pfx
```

Only Administrators and the service may read the key:

```powershell
icacls C:\itams\certs /inheritance:r /grant "Administrators:(OI)(CI)F" "NT AUTHORITY\LocalService:(OI)(CI)R"
```

No company CA? A self-signed certificate works but every browser warns until the certificate is
installed on the PCs (by Group Policy). Prefer the company CA.

---

## 6. Settings (`backend\.env`)

```powershell
cd C:\itams\app\backend
Copy-Item .env.example .env
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"    # use as JWT_SECRET
notepad .env
```

Fill in:

```ini
NODE_ENV=production
PORT=443
HOST=0.0.0.0

DB_HOST=localhost
DB_PORT=5432
DB_NAME=IT_Asset_Management
DB_USER=itasset_user
DB_PASSWORD=<the app password from 4.2>

JWT_SECRET=<the 96-character value you just generated>
JWT_EXPIRES_IN=8h

FRONTEND_DIST=..\frontend\frontend-ui\dist
TLS_CERT_FILE=C:\itams\certs\itams.crt
TLS_KEY_FILE=C:\itams\certs\itams.key
```

Leave `CORS_ORIGIN` and `TRUST_PROXY` out. Protect the file:

```powershell
icacls C:\itams\app\backend\.env /inheritance:r /grant "Administrators:F" "NT AUTHORITY\LocalService:R"
```

If IIS or another program already uses port 443 on this server, stop it or pick another port
(e.g. `PORT=8443`, then staff open `https://itams.dizonfarms.local:8443` and the firewall rule in
step 8 uses that port).

Test it once in the foreground — it must print `Server running on https://0.0.0.0:443 (production)`.
If a setting is unsafe it stops and lists what to fix.

```powershell
node dist\src\server.js
```

Press Ctrl+C, then install it as a service.

---

## 7. Run as a Windows service

```powershell
$nssm = "C:\itams\tools\nssm.exe"
& $nssm install itams "C:\Program Files\nodejs\node.exe" "dist\src\server.js"
& $nssm set itams AppDirectory C:\itams\app\backend
& $nssm set itams ObjectName "NT AUTHORITY\LocalService" ""
& $nssm set itams Start SERVICE_AUTO_START
& $nssm set itams AppStdout C:\itams\logs\itams.log
& $nssm set itams AppStderr C:\itams\logs\itams-error.log
& $nssm set itams AppRotateFiles 1
& $nssm set itams AppRotateBytes 10485760
& $nssm set itams AppExit Default Restart

icacls C:\itams\app  /grant "NT AUTHORITY\LocalService:(OI)(CI)RX"
icacls C:\itams\logs /grant "NT AUTHORITY\LocalService:(OI)(CI)M"

Start-Service itams
Get-Content C:\itams\logs\itams.log -Tail 5
```

The service runs as the low-privilege LocalService account, starts with Windows, and restarts
itself if it stops.

---

## 8. Firewall

Allow HTTPS from the office (and VPN) subnets only:

```powershell
New-NetFirewallRule -DisplayName "ITAMS HTTPS (office only)" -Direction Inbound -Protocol TCP `
  -LocalPort 443 -RemoteAddress 192.168.10.0/24 -Action Allow     # use your subnets, comma-separated
```

Check that nothing opens PostgreSQL to the network (this should list nothing enabled for 5432):

```powershell
Get-NetFirewallPortFilter | Where-Object LocalPort -eq 5432 | Get-NetFirewallRule | Where-Object Enabled -eq True
```

Do **not** forward port 443 on the company router to this server.

---

## 9. First sign-in

1. From a staff PC, open `https://itams.dizonfarms.local`. The padlock must show no warning.
2. If you have no active Super Admin yet: use **Create Account**, then approve it on the server:

   ```sql
   UPDATE users SET is_active = true, role = 'Super Admin' WHERE email = 'your.name@dizonfarms.net';
   ```

New accounts start inactive with the read-only **Viewer** role. Approve them and set the right role
the same way (`IT Support`, `IT Manager`, `IT Administrator`, `Procurement`, `Viewer`).

---

## 10. Backups

### 10.1 Daily backup

1. Create a local Windows user **itams-backup** (not an administrator). Give it modify rights on
   `D:\itams-backups` and on the NAS folder.
2. Sign in once as that user and create `%APPDATA%\postgresql\pgpass.conf` with one line:

   ```
   localhost:5432:IT_Asset_Management:itasset_backup:<the backup password from 4.2>
   ```

3. As Administrator, schedule the script for 02:30 every day:

   ```powershell
   $action  = New-ScheduledTaskAction -Execute "powershell.exe" -Argument `
     '-NoProfile -ExecutionPolicy Bypass -File C:\itams\app\deploy\windows\backup-db.ps1 -CopyTo "\\nas\itams-backups"'
   $trigger = New-ScheduledTaskTrigger -Daily -At 2:30am
   Register-ScheduledTask -TaskName "ITAMS database backup" -Action $action -Trigger $trigger `
     -User "$env:COMPUTERNAME\itams-backup" -Password (Read-Host "itams-backup Windows password") -RunLevel Limited
   Start-ScheduledTask -TaskName "ITAMS database backup"
   ```

4. Check `D:\itams-backups\backup.log` for an `OK` line, and that the file reached the NAS.

The script checks each dump can be read back, keeps 30 days, and marks the task as failed if
anything goes wrong. Change `-PgBin`, `-BackupDir`, `-KeepDays` if your paths differ.

### 10.2 Test a restore every month

A backup only counts once it has been restored. Restore the newest dump into a scratch database
and compare counts:

```powershell
cd "C:\Program Files\PostgreSQL\18\bin"
.\createdb.exe -U postgres itams_restore_test
.\pg_restore.exe -U postgres -d itams_restore_test --no-owner (Get-ChildItem D:\itams-backups\itams_*.dump | Sort-Object LastWriteTime | Select-Object -Last 1).FullName
.\psql.exe -U postgres -d itams_restore_test -c "SELECT (SELECT count(*) FROM assets) AS assets, (SELECT count(*) FROM audit_logs) AS audit, (SELECT count(*) FROM users) AS users;"
.\dropdb.exe -U postgres itams_restore_test
```

### 10.3 Recover after a failure

```powershell
Stop-Service itams
cd "C:\Program Files\PostgreSQL\18\bin"
.\psql.exe -U postgres -c "ALTER DATABASE \"IT_Asset_Management\" RENAME TO \"IT_Asset_Management_broken\";"
.\createdb.exe -U postgres IT_Asset_Management
.\pg_restore.exe -U postgres -d IT_Asset_Management --no-owner D:\itams-backups\itams_<date>.dump
.\psql.exe -U postgres -d IT_Asset_Management -f C:\itams\app\database\production-hardening.sql
Start-Service itams
```

Keep the `_broken` database until you have confirmed the restored data, then drop it.

---

## 11. Updating to a new version

Only deploy what is merged into `main` with a green CI.

```powershell
Start-ScheduledTask -TaskName "ITAMS database backup"     # fresh backup first; check backup.log
cd C:\itams\app
git pull origin main

cd backend;              npm ci; npm run build
cd ..\frontend\frontend-ui; npm ci; npm run build
cd ..\..\backend
# migrations as admin, exactly as in 4.4, then:
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -U postgres -d IT_Asset_Management -f ..\database\production-hardening.sql
Restart-Service itams
```

If the new version misbehaves: `git checkout <previous commit>`, rebuild, restart; restore the
backup only if the data itself was damaged.

---

## 12. Regular checks

| When | Check |
| --- | --- |
| Daily (automatic) | Backup task ran; `backup.log` ends with `OK`. |
| Weekly | `C:\itams\logs\itams-error.log` has no repeated errors. |
| Monthly | Restore test (10.2). Review active users; deactivate people who left. Install Windows, Node.js and PostgreSQL security updates. |
| Before the certificate expires | Replace `itams.crt` / `itams.key`, then `Restart-Service itams`. |

---

## 13. Known limits (to plan next)

- **Deactivated users** keep access until their current sign-in expires (`JWT_EXPIRES_IN`, 8 hours). For an urgent removal, also change `JWT_SECRET` and restart: everyone has to sign in again.
- **Approving accounts** is done in SQL (step 9); there is no approval screen yet.
- **Not every table has a migration** (`purchase_requests`, spare tables, licences, storage). A brand-new empty database cannot be built from the repository alone, which is why step 4.3 copies the current one. Adding those migrations is the next database task.
- **Sign-in limits** are kept in memory of the one server process; they reset when the service restarts.

---

## Appendix: Linux server

Same steps, different commands (Ubuntu 24.04 shown):

- Install Node.js 24 and PostgreSQL 18 from their official repositories. In `postgresql.conf` set `listen_addresses = 'localhost'`.
- Create a system user and the folders: `sudo useradd --system --home /opt/itams itams`, clone to `/opt/itams/app`, build as in step 3.
- Database: steps 4.2–4.6 with `sudo -u postgres psql`.
- Certificate: put `itams.crt` / `itams.key` in `/opt/itams/certs`, `chown root:itams`, `chmod 640` on the key.
- `.env`: as in step 6 with `FRONTEND_DIST=../frontend/frontend-ui/dist` and the `/opt/itams/certs/...` paths; `chown root:itams`, `chmod 640`.
- Service: `sudo cp deploy/linux/itams.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now itams`. It may use port 443 without running as root.
- Firewall: `sudo ufw allow from 192.168.10.0/24 to any port 443 proto tcp`, `sudo ufw enable`.
- Backups: `.pgpass` for the backup account (`chmod 600`), then a cron line running `deploy/linux/backup-db.sh` (see the header of the script), with `COPY_TO` set to the mounted NAS folder.
