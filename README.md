# Robotech Portable Website

This project is structured to run on a Linux/Ubuntu server while staying portable enough to move between machines without code changes.

## Stack

- Node.js + Express
- SQLite database
- Static front-end served from the project root

## Run locally

1. Install Node.js 18+ on your machine.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Configure the initial administrator before the first start. Copy `.env.example` to `.env`, then set `ADMIN_EMAIL` and a unique `ADMIN_PASSWORD` (at least 16 characters for production). No admin account exists until those values are set and the server is restarted. Keep `.env` private and never commit it.
4. Start the app:
   ```bash
   npm start
   ```
5. Open the site at:
   ```bash
   http://localhost:3000
   ```

By default, `server.js` listens on `0.0.0.0` (or `process.env.HOST`), making it compatible both locally and when deployed to cloud platforms like Render.

## Deploying to Render (Free Online Hosting)

You can host this website online for **free** on Render (https://render.com):

### Option A: Automatic Blueprint Deployment (Recommended)
1. Push your repository to GitHub or GitLab.
2. Go to [Render Dashboard](https://dashboard.render.com/) and click **New +** -> **Blueprint**.
3. Connect your Git repository. Render will automatically detect `render.yaml`.
4. Render will prompt you for Environment Variables:
   - `ADMIN_EMAIL`: Your initial admin email (e.g. `robotechtechnologi@gmail.com`)
   - `ADMIN_PASSWORD`: A secure password (min 16 chars) for the admin account
   - `SMTP_USER`: Gmail address (e.g. `israelmwanga13@gmail.com`)
   - `SMTP_PASS`: Gmail App Password
   - `MAIL_FROM`: Sender address header
5. Click **Apply**. Render will build and deploy your app with a free HTTPS domain (e.g. `https://robotech-website.onrender.com`).

### Option B: Manual Web Service Deployment
1. Log in to [Render](https://dashboard.render.com/).
2. Click **New +** -> **Web Service** and select your repository.
3. Configure the service:
   - **Name**: `robotech-website`
   - **Environment**: `Node`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Instance Type**: `Free`
   - **Health Check Path**: `/health`
4. In **Advanced** -> **Environment Variables**, add:
   - `HOST`: `0.0.0.0`
   - `NODE_ENV`: `production`
   - `ADMIN_EMAIL`: `robotechtechnologi@gmail.com`
   - `ADMIN_PASSWORD`: `<your-secure-admin-password>`
   - `SMTP_HOST`: `smtp.gmail.com`
   - `SMTP_PORT`: `587`
   - `SMTP_USER`: `israelmwanga13@gmail.com`
   - `SMTP_PASS`: `<your-google-app-password>`
   - `MAIL_FROM`: `Robotech Technologies <israelmwanga13@gmail.com>`
5. Click **Create Web Service**. Your website is now live on Render!

## Accounts and access

- Everyone signs in from the same **Sign in** link. The server looks up the account by email and assigns the workspace from its stored role; the browser cannot select or promote a role at login.
- Customers can register and submit service requests. Enter the six-digit verification code sent to their email; it expires in 10 minutes and is locked after five incorrect attempts. The login page can resend a fresh code. With SMTP unset in development, the code is printed in the Node terminal and shown on the verification screen. Production registrations require working SMTP settings.
- Technicians can apply using the account type selector during registration. They must verify their email, then wait for an administrator to approve the application. Approved technicians only see and update work assigned to their name.
- The first administrator is created from `ADMIN_NAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` when the database starts. These values only create the initial account; changing the environment later does not reset an existing admin password.
- The example SMTP settings are prefilled for the supplied Gmail account. Create a Google App Password and put it in `SMTP_PASS` in the ignored local `.env`; do not use or share the normal Gmail password. Gmail requires 2-Step Verification to create an app password.
- **Forgot password** sends a separate six-digit reset code to a verified account email. It expires in 10 minutes, permits five attempts, and changing the password revokes that account's existing sessions.
- Use HTTPS for live hosting. Sessions are held in browser local storage, so sign out on shared devices.

## Admin dashboard

Administrators can review customer accounts and order history, assign technicians and update order statuses, approve technician applications, manage technician skills and account access, and add or edit store products and offered services. Suspending a customer or technician blocks sign-in and revokes their current sessions. A technician added by an administrator can use **Forgot password?** to set an initial password.

The **Server logs** section shows the latest 250 application/API request events and errors in memory. It records method, path, status, duration, and application errors—not request bodies or operating-system logs—and is cleared when the server restarts.

## Configure Gmail delivery

The configured verification-code sender is `israelmwanga13@gmail.com`. Gmail needs an App Password; the normal Google account password will not work.

1. Sign in to that Gmail account and enable Google 2-Step Verification at [Google Account Security](https://myaccount.google.com/security).
2. Open [Google App Passwords](https://myaccount.google.com/apppasswords). Create an app password named `Robotech Website` and copy the generated password. If Google does not show the App Passwords page, the account or organization may not permit app passwords.
3. Open this project's local `.env` file. It is ignored by Git. Set `SMTP_PASS` to the generated App Password, removing any spaces Google displays. Do not paste it into chat, source files, or `.env.example`.
4. In the same `.env`, set `ADMIN_PASSWORD` to a new, unique admin password of at least 16 characters. The administrator signs in with `ADMIN_EMAIL=robotechtechnologi@gmail.com`; verification and reset codes are sent by `SMTP_USER=israelmwanga13@gmail.com` using `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, `SMTP_SECURE=false`, and `MAIL_FROM=Robotech Technologies <israelmwanga13@gmail.com>`. Make sure you can access both mailboxes.
5. Save `.env` and restart the Node app so it loads the settings. On Windows, stop the existing `node server.js` process and run `npm start` again. On Ubuntu with PM2, run `pm2 restart robotech --update-env` from the project directory.
6. Visit `http://localhost:3000/login`, create a test customer account using an email address you can open, and confirm the six-digit code arrives. Then test **Forgot password?** using that same account. Do not use the Robotech sender address as the test recipient unless you also want its inbox to receive those test messages.
7. Check the Node terminal if sending fails. `535` or authentication errors usually mean the App Password is wrong, 2-Step Verification is not enabled, or Google restricted SMTP access. A real production deployment should use the public HTTPS domain; SMTP sends the code to each registering user's address.

The app only creates the initial administrator when it starts and both `ADMIN_EMAIL` and `ADMIN_PASSWORD` are set. If an account with that email already exists, changing `.env` does not reset its password. Use the account's **Forgot password?** flow or have an administrator reset it.

## Run on Ubuntu server

```bash
sudo apt update
sudo apt install -y nodejs npm
cd /path/to/robotech-website
npm install
npm start
```

For production, it is recommended to run the app with a process manager such as PM2:

```bash
sudo npm install -g pm2
pm2 start server.js --name robotech
pm2 save
pm2 startup
```

## Domain + HTTPS with Nginx

For a real domain name and HTTPS, run the app on a local port such as `3000` and let Nginx proxy traffic to it.

Example Nginx server block:

```nginx
server {
    listen 80;
    server_name yourdomain.com www.yourdomain.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name yourdomain.com www.yourdomain.com;

    ssl_certificate /etc/letsencrypt/live/yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/yourdomain.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Install Nginx and Certbot on Ubuntu:

```bash
sudo apt install nginx certbot python3-certbot-nginx
sudo certbot --nginx -d yourdomain.com -d www.yourdomain.com
```

## Portability notes

- The app uses environment variables instead of Windows-only paths.
- The database is stored in the project `data/` folder, which makes migration easy.
- Static assets and backend logic are combined in one project directory for simple deployment.
- No hardcoded Windows drive paths or machine-specific file locations are used.

## Files

- `server.js` – backend and static file server
- `index.html` – front-end interface
- `data/robotech.db` – SQLite database generated automatically
