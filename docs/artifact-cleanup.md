# Cleaning up old artifacts

Until migration `0004`, deleting an audit removed only `audits/<id>/audit.json` and
left `audits/<id>/raw/*` in R2. New deletions remove the whole folder. This is a
proposal for what older deletions left behind. **Nothing here runs by itself.**

An object is an orphan when its key is `audits/<id>/…` and no row in `audits` has
that id.

1. List the ids that still exist:

   ```bash
   pnpm --dir apps/worker exec wrangler d1 execute ally-audits --remote --json \
     --command "SELECT id FROM audits" > ids.json
   ```

2. List the objects through R2's S3 API with a token that can only **read** this
   bucket (`wrangler` cannot list objects), and keep the ones without a row:

   ```bash
   aws s3api list-objects-v2 --bucket ally-audit-artifacts --prefix audits/ \
     --endpoint-url "https://$CLOUDFLARE_ACCOUNT_ID.r2.cloudflarestorage.com" \
     --query 'Contents[].[Key]' --output text > keys.txt

   jq -r '.[0].results[].id' ids.json | sort > ids.txt
   awk -F/ 'NR == FNR { known[$1]; next } !($2 in known)' ids.txt keys.txt > orphans.txt
   wc -l keys.txt orphans.txt
   ```

3. Read `orphans.txt`. If `ids.txt` is empty every object looks like an orphan:
   stop, step 1 failed.
4. Only then, with a token that can write, delete them:

   ```bash
   while read -r key; do
     pnpm --dir apps/worker exec wrangler r2 object delete "ally-audit-artifacts/$key" --remote
   done < orphans.txt
   ```

The alternative is a lifecycle rule that deletes everything older than some age. It is
one click and needs no script, but it also deletes reports people still want.
