# NoobChart — Azure for Students Deployment Guide

> **Important Technical Note on Chart Lag:**
> NoobChart's chart engine runs **100% client-side in your browser** (WebGL2 + JavaScript connecting directly to Binance/Kraken/Coinbase/Hyperliquid and Supabase). Moving hosting from Vercel to Azure changes **server/CDN hosting**, not browser GPU FPS. The lag & jump fix we just applied (`WebGL2` + `1.5x` DPR + `TradingView 1:1` scroll) is already in your local build and ready to push to Azure (and/or redeploy to Vercel).

You have two ways to deploy on **Azure for Students** ($100 free credit + free tier):

---

## Option 1: Azure App Service (Dedicated Server — `B1` / `B2` / `P1v3`)
Best if you want a dedicated Node compute server with Brotli/Gzip RAM caching using your Azure Student credit.

### Repo files already configured:
- `server.mjs` — binds `0.0.0.0:$PORT` (default `8080`), serves `public/` from memory with Brotli/Gzip, ETag, clean URLs (`/chart`, `/markets`, `/account`, `/login`, `/signup`), and `/healthz` health check.
- `package.json` — `"build": "node build.mjs && npm run build:css"`, `"start": "node server.mjs"`.
- `Dockerfile` & `.dockerignore` — ready if you choose Docker Container on App Service or Azure Container Apps.

### Steps via Azure CLI (`az`):
1. Install Azure CLI (macOS):
   ```bash
   brew install azure-cli
   ```
2. Log in with your Azure Student account:
   ```bash
   az login
   ```
3. Create Resource Group + Dedicated Plan + Web App (using Azure Student credit, Node 22 LTS):
   ```bash
   az group create --name noobchart-rg --location centralindia
   az appservice plan create --name noobchart-plan --resource-group noobchart-rg --sku B2 --is-linux
   az webapp create --name noobchart-app --resource-group noobchart-rg --plan noobchart-plan --runtime "NODE:22-lts"
   ```
   *(You can use `--sku B1`, `B2`, `S1`, or `P1v3` depending on how much of your $100 Azure Student credit you want to allocate, and set `--location centralindia` or `eastus`.)*
4. Configure startup & deploy directly from local folder (auto-builds `npm run build` and runs `npm start`):
   ```bash
   az webapp config set --resource-group noobchart-rg --name noobchart-app --startup-file "npm start"
   az webapp up --resource-group noobchart-rg --name noobchart-app --runtime "NODE:22-lts" --sku B2
   ```
5. Verify health endpoint:
   `https://noobchart-app.azurewebsites.net/healthz` -> `{"ok":true}`
6. Attach custom domain (`www.noobchart.com`) in **Azure Portal -> App Service -> Custom domains** (add CNAME `www` -> `noobchart-app.azurewebsites.net` + free App Service Managed Certificate).

---

## Option 2: Azure Static Web Apps (Global Edge CDN + Auto GitHub CI)
Best if you want global static CDN hosting with zero server maintenance ($0 Free tier or $9 Standard tier).

### Repo files already configured:
- `staticwebapp.config.json` (also copied into `public/staticwebapp.config.json` by `build.mjs`).
- `.github/workflows/azure-static-web-apps.yml` — runs `npm ci && npm run build` and deploys `public/`.

### Steps:
1. Push this repo to a **GitHub** repository (`git remote add origin <your-github-repo-url> && git push -u origin main`).
2. In **Azure Portal**, click **Create a resource -> Static Web App**:
   - Subscription: **Azure for Students**
   - Deployment source: **GitHub** -> select your repo & `main` branch
   - Build Presets: **Custom**
   - App location: `/`
   - Output location: `public`
3. Alternatively deploy right from CLI without GitHub using SWA CLI:
   ```bash
   npm run build
   npx --yes @azure/static-web-apps-cli deploy ./public --deployment-token <YOUR_SWA_TOKEN> --env production
   ```
