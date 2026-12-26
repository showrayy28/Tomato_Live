# 🚀 Manual Deployment Instructions for User

## ⚠️ IMPORTANT: Manual Steps Required

The deployment **configuration** is complete and committed, but the actual deployment to Render.com requires **manual setup** that only you (the repository owner) can perform.

---

## 📋 Step-by-Step Deployment

### Step 1: Create Render.com Account
1. Go to https://render.com
2. Sign up with your GitHub account
3. Verify your email

### Step 2: Connect Repository
1. In Render dashboard, click **"New"** → **"Blueprint"**
2. Click **"Connect GitHub"** (if not already connected)
3. Authorize Render to access your repositories
4. Select repository: **`showrayy28/Tomato_Live`**
5. Render will automatically detect `render.yaml`

### Step 3: Review Configuration
Render will show you the services it will create:

**Services:**
- ✅ `tomato-live-api` (Web Service, Free tier)
- ✅ `tomato-live-worker` (Worker, **Starter tier $7/month**)
- ✅ `tomato-db` (PostgreSQL, Free tier)
- ✅ `tomato-redis` (Redis, Free tier)

**Environment Variables:**
- `JWT_SECRET` - Will be auto-generated
- `WEBHOOK_SECRET` - Will be auto-generated  
- `DATABASE_URL` - Auto-linked from database
- `REDIS_URL` - Auto-linked from Redis
- All others configured in render.yaml

### Step 4: Deploy
1. Click **"Apply"** button
2. Render will start creating services
3. Expected time: **5-10 minutes**

**What happens during deployment:**
1. PostgreSQL database created
2. Redis instance created
3. API service builds: `npm install && npm run build && npm run migrate`
4. Worker service builds: `npm install && npm run build`
5. Migrations run automatically ✅
6. Services start and health checks begin

### Step 5: Monitor Deployment
Watch the deployment logs:

1. **API Service:**
   - Build logs: Should show TypeScript compilation
   - Migration logs: Look for "✅ All migrations completed successfully"
   - Startup logs: "🚀 Tomato Live API server listening on port 10000"

2. **Worker Service:**
   - Build logs: TypeScript compilation
   - Startup logs: "🔧 Tomato Live Worker started"
   - Heartbeat logs: "💓 Worker heartbeat at [timestamp]" (every 10 seconds)

3. **Database:**
   - Status should be "Available"
   - Connection string will be auto-linked to services

### Step 6: Verify Deployment

Once deployment is complete, test your endpoints:

```bash
# Get your API URL from Render dashboard (will be like):
# https://tomato-live-api.onrender.com

# Test 1: Health Check
curl https://tomato-live-api.onrender.com/health
# Expected: {"status":"ok"}

# Test 2: Readiness Check
curl https://tomato-live-api.onrender.com/ready
# Expected: {"status":"ready","postgres":"connected","redis":"connected"}

# Test 3: API Documentation
# Open in browser:
https://tomato-live-api.onrender.com/docs
# Should show Swagger UI
```

### Step 7: Verify Database Migrations

Connect to your database to verify schema:

1. In Render dashboard, go to `tomato-db` database
2. Click "Connect" → Copy "External Connection String"
3. Run locally (requires psql installed):

```bash
psql "postgresql://tomato_live_user:...@dpg-xxx.render.com/tomato_live"

# Once connected:
\dt                           # List tables (should show 13 tables)
SELECT * FROM schema_migrations;  # Should show version '001_init'
\d riders                     # Check riders table structure
# Should see capacity_check constraint
```

### Step 8: Update BUILD_LOG

After successful deployment, update `docs/BUILD_LOG.md`:

1. Find the C04 section
2. Update "Deployment Status" from "⏳ Configuration ready" to "✅ Deployed"
3. Add deployed URLs:
   ```
   **Deployed URLs:**
   - API: https://tomato-live-api.onrender.com
   - Docs: https://tomato-live-api.onrender.com/docs
   - Worker: (background service, no public URL)
   ```
4. Commit and push:
   ```bash
   git add docs/BUILD_LOG.md
   git commit -m "docs: add deployed URLs to BUILD_LOG"
   git push origin main
   ```

---

## 🐛 Troubleshooting

### Issue: Worker Deployment Fails

**Reason:** Free tier doesn't support workers

**Solution:**
1. Upgrade worker to **Starter plan** ($7/month)
2. In Render dashboard: `tomato-live-worker` → Settings → Plan → Starter

### Issue: Migrations Fail

**Symptoms:**
- API service fails to start
- Logs show database connection errors

**Solution:**
1. Check API service logs for specific error
2. Verify DATABASE_URL is set
3. Check database status (should be "Available")
4. If needed, run migrations manually:
   - Go to API service → Shell
   - Run: `npm run migrate`

### Issue: Free Tier Sleep

**Problem:** 
- API goes to sleep after 15 minutes of inactivity
- First request takes ~30 seconds (cold start)

**Solutions:**

**Option A: Keep-alive service (Free)**
1. Use https://cron-job.org
2. Create new cron job
3. URL: `https://tomato-live-api.onrender.com/health`
4. Schedule: Every 10 minutes
5. This prevents sleep

**Option B: Upgrade to paid plan**
1. Upgrade API to Starter plan ($7/month)
2. Total cost: $14/month (API + Worker)
3. Always-on, no cold starts

### Issue: Database Expires

**Problem:** Free PostgreSQL expires after 90 days

**When:** ~25 March 2027 (created today)

**Solution:**
- For contest (deadline 31 Jan 2027): ✅ No action needed
- After contest: Upgrade to Standard plan ($7/month) for persistence

---

## 💰 Cost Summary

### Minimum for Contest
- API: **Free**
- Worker: **$7/month** (Starter)
- Database: **Free** (90 days)
- Redis: **Free**
- **Total: $7/month**

### Recommended (Always-on)
- API: **$7/month** (Starter)
- Worker: **$7/month** (Starter)
- Database: **$7/month** (Standard, persistent)
- Redis: **Free**
- **Total: $21/month**

---

## 📝 Post-Deployment Checklist

After successful deployment:

**Verification:**
- [ ] `/health` returns 200
- [ ] `/ready` returns 200 with connected databases
- [ ] `/docs` renders Swagger UI
- [ ] Worker logs show heartbeat every 10 seconds
- [ ] Database has 13 tables
- [ ] `schema_migrations` table shows '001_init'
- [ ] Can connect to database with psql

**Documentation:**
- [ ] Update BUILD_LOG.md with deployed URLs
- [ ] Update README.md "Live Demo" link
- [ ] Test all curl examples in README with real URL
- [ ] Record deployment timestamp

**Testing:**
- [ ] Run C05-C23 against deployed database
- [ ] Verify constraints work (try to violate them)
- [ ] Test with real Redis (not local)

**Security:**
- [ ] Verify JWT_SECRET is randomly generated (check env vars)
- [ ] Verify WEBHOOK_SECRET is randomly generated
- [ ] No secrets in git history
- [ ] Database connection uses SSL

---

## 🎯 Next Steps After Deployment

1. **Continue with C05 (JWT Auth)**
   - Now you have a real database to test against
   - Login endpoint will work with real user records
   
2. **Resolve DEV-001 (Docker Issue)**
   - You now have remote database
   - Update `.env` with Render database URLs
   - Can develop locally against cloud database
   - Or install Docker Desktop for local development

3. **Add Integration Tests**
   - Database is available for constraint tests
   - Test capacity violations
   - Test duplicate offer prevention
   - Test unique assignment constraint

---

## 📞 Need Help?

**Render Documentation:**
- Blueprints: https://render.com/docs/blueprint-spec
- PostgreSQL: https://render.com/docs/databases
- Redis: https://render.com/docs/redis
- Workers: https://render.com/docs/background-workers

**Common Issues:**
- Build failures: Check package.json has all dependencies
- Migration failures: Verify DATABASE_URL and check logs
- Worker not running: Verify plan is Starter or above

**Community:**
- Render Community: https://community.render.com
- GitHub Issues: https://github.com/showrayy28/Tomato_Live/issues

---

**Last Updated:** 26 Dec 2026, 18:30 IST
