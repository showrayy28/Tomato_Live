# Tomato Live: Deployment Guide

## 🚀 Quick Deploy to Render.com

### Prerequisites
- GitHub account with this repository
- Render.com account (free tier available)

### Option A: Automatic Deploy via render.yaml

1. **Connect Repository to Render**
   - Go to https://dashboard.render.com
   - Click "New" → "Blueprint"
   - Connect your GitHub account
   - Select repository: `showrayy28/Tomato_Live`
   - Render will automatically detect `render.yaml`

2. **Review Configuration**
   - API Service: `tomato-live-api` (Free tier)
   - Worker Service: `tomato-live-worker` (Starter tier - $7/month)
   - PostgreSQL: `tomato-db` (Free tier)
   - Redis: `tomato-redis` (Free tier)

3. **Environment Variables**
   - `JWT_SECRET` and `WEBHOOK_SECRET` will be auto-generated
   - All other variables configured in `render.yaml`

4. **Deploy**
   - Click "Apply"
   - Wait 5-10 minutes for initial deployment
   - Migrations run automatically as part of build command

5. **Verify**
   - Check API URL: `https://tomato-live-api.onrender.com/health`
   - Check docs: `https://tomato-live-api.onrender.com/docs`
   - Check ready: `https://tomato-live-api.onrender.com/ready`

### Option B: Manual Setup (Alternative)

#### 1. Create PostgreSQL Database
1. Dashboard → "New" → "PostgreSQL"
2. Name: `tomato-db`
3. Database: `tomato_live`
4. Region: Singapore (or closest to you)
5. Plan: Free
6. Click "Create Database"
7. Copy connection string (Internal Database URL)

#### 2. Create Redis Instance
1. Dashboard → "New" → "Redis"
2. Name: `tomato-redis`
3. Region: Singapore
4. Plan: Free
5. Maxmemory Policy: `noeviction`
6. Click "Create Redis"
7. Copy connection string (Internal Redis URL)

#### 3. Create API Web Service
1. Dashboard → "New" → "Web Service"
2. Connect repository: `showrayy28/Tomato_Live`
3. Name: `tomato-live-api`
4. Region: Singapore
5. Branch: `main`
6. Runtime: Node
7. Build Command: `npm install && npm run build && npm run migrate`
8. Start Command: `node dist/api/server.js`
9. Plan: Free
10. Add Environment Variables:
    ```
    NODE_ENV=production
    PORT=10000
    DATABASE_URL=[paste PostgreSQL internal URL]
    REDIS_URL=[paste Redis internal URL]
    JWT_SECRET=[generate 64 char random string]
    WEBHOOK_SECRET=[generate 64 char random string]
    ENABLE_EVAL_HOOKS=true
    ```
11. Advanced → Health Check Path: `/health`
12. Click "Create Web Service"

#### 4. Create Worker Service
1. Dashboard → "New" → "Background Worker"
2. Same repository
3. Name: `tomato-live-worker`
4. Build Command: `npm install && npm run build`
5. Start Command: `node dist/worker/index.js`
6. Plan: Starter ($7/month - free tier doesn't support workers)
7. Add same environment variables as API (except PORT)
8. Click "Create Worker"

---

## 🔍 Post-Deployment Verification

### 1. Check API Health
```bash
curl https://tomato-live-api.onrender.com/health
# Expected: {"status":"ok"}
```

### 2. Check Readiness (Database Connectivity)
```bash
curl https://tomato-live-api.onrender.com/ready
# Expected: {"status":"ready","postgres":"connected","redis":"connected"}
```

### 3. Check API Documentation
Open in browser: `https://tomato-live-api.onrender.com/docs`

### 4. Verify Migrations Ran
Check Render logs:
- Go to API service → Logs
- Look for: "✅ All migrations completed successfully"
- Look for: "✅ Configuration validated successfully"

### 5. Check Worker Heartbeat
Check Worker logs:
- Go to Worker service → Logs
- Look for: "💓 Worker heartbeat at [timestamp]"
- Should appear every 10 seconds

### 6. Test Database Connection Locally
```bash
# Get connection string from Render dashboard (External Database URL)
psql "postgresql://tomato_live_user:...@dpg-xxx.render.com/tomato_live"

# List tables
\dt

# Expected: 13 tables (users, riders, restaurants, orders, etc.)

# Check migrations
SELECT * FROM schema_migrations;
# Expected: version = '001_init'
```

---

## 🐛 Troubleshooting

### Issue: Build Fails on Render

**Check:**
1. Build logs for npm install errors
2. TypeScript compilation errors
3. Migration errors

**Common fixes:**
- Ensure all dependencies in package.json
- Check tsconfig.json is committed
- Verify DATABASE_URL is set correctly

### Issue: Migrations Don't Run

**Check:**
1. Build command includes `npm run migrate`
2. DATABASE_URL environment variable is set
3. Database is accessible from Render

**Manual migration:**
```bash
# In Render Shell (API service → Shell)
npm run migrate
```

### Issue: Worker Not Starting

**Check:**
1. Worker service is on paid plan (Starter or above)
2. Build succeeded
3. Environment variables are set
4. Check worker logs for errors

### Issue: /ready Returns 503

**Possible causes:**
1. Database not accessible → Check DATABASE_URL
2. Redis not accessible → Check REDIS_URL
3. Network connectivity issue → Check Render status page
4. Database credentials expired → Regenerate in dashboard

**Debug:**
```bash
# Check API logs for connection errors
# Look for: "[ioredis] Unhandled error event"
# Look for: "PostgreSQL connection failed"
```

### Issue: Free Tier Limitations

**Render Free Tier:**
- Web services sleep after 15 minutes of inactivity
- First request after sleep takes ~30 seconds (cold start)
- 750 hours/month total across all free services
- Database expires after 90 days

**Workarounds:**
1. Keep service alive with cron ping: https://cron-job.org
   - Ping `/health` every 10 minutes
2. Upgrade to paid plan for always-on service
3. Use alternative: Railway.app, Fly.io

---

## 💰 Cost Breakdown

### Free Tier (Minimum for contest)
- API Service: Free
- PostgreSQL: Free (90 days)
- Redis: Free
- **Worker: $7/month** (required - no free tier for workers)
- **Total: $7/month**

### Recommended (Always-on)
- API Service: Starter ($7/month)
- Worker: Starter ($7/month)
- PostgreSQL: Standard ($7/month - persists beyond 90 days)
- Redis: Free
- **Total: $21/month**

### Alternative Free Options

**Railway.app:**
- $5 free credit/month
- PostgreSQL and Redis included
- Worker supported on free tier
- Good for contest duration

**Fly.io:**
- Generous free tier
- PostgreSQL and Redis included
- More complex setup

---

## 🔐 Security Considerations

### Production Checklist
- [ ] JWT_SECRET is randomly generated (64+ characters)
- [ ] WEBHOOK_SECRET is randomly generated
- [ ] Database connection uses SSL
- [ ] Redis connection uses TLS (if supported)
- [ ] No secrets committed to git
- [ ] Environment variables set via dashboard (not hardcoded)
- [ ] ENABLE_EVAL_HOOKS=true only on contest deployment

### Post-Contest
- [ ] Rotate JWT_SECRET
- [ ] Rotate WEBHOOK_SECRET
- [ ] Set ENABLE_EVAL_HOOKS=false
- [ ] Review and restrict Redis IP whitelist
- [ ] Enable database backups
- [ ] Set up monitoring and alerts

---

## 📊 Monitoring

### Essential Metrics to Track
1. **API Response Time**: `/health` should be < 200ms
2. **Database Connections**: Should not exceed pool size (20)
3. **Worker Heartbeat**: Should log every 10 seconds
4. **Error Rate**: Check logs for unexpected errors
5. **Memory Usage**: Watch for leaks

### Render Dashboard
- CPU and Memory usage graphs
- Request logs (last 1000 requests)
- Build and deploy history
- Real-time logs streaming

### Setting Up Alerts
Render doesn't provide built-in alerts on free tier.

**Options:**
1. Use external monitoring: UptimeRobot, Pingdom
2. Set up log-based alerts: Logtail, Papertrail
3. Use Render webhooks to notify on deploy

---

## 🔄 Deployment Updates

### Automatic Deploys
Render automatically deploys on push to `main` branch (if `autoDeploy: true` in render.yaml).

### Manual Deploy
1. Go to service in dashboard
2. Click "Manual Deploy" → "Deploy latest commit"

### Rollback
1. Go to "Events" tab
2. Find previous successful deploy
3. Click "Rollback to this deploy"

---

## 📝 Environment-Specific Notes

### Development (.env)
```bash
NODE_ENV=development
PORT=3000
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/tomato_live
REDIS_URL=redis://localhost:6379
JWT_SECRET=dev_secret_at_least_32_characters_long
WEBHOOK_SECRET=dev_webhook_secret_key
ENABLE_EVAL_HOOKS=true
```

### Staging
Same as production but separate database instances.

### Production
All secrets from Render dashboard, never hardcoded.
