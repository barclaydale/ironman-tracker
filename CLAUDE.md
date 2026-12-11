# Notes for Claude

## Pushing changes

The owner wants changes pushed straight to `main`, without asking first:
make the change, test it (e.g. `npm run dev` plus a Playwright check), then
commit and `git push origin HEAD:main`. Vercel deploys `main` to the live site.

Don't force-push `main`. If the push is rejected because `main` has commits you
don't have, merge them in (`git fetch origin main && git merge --no-edit FETCH_HEAD`)
and push again.
