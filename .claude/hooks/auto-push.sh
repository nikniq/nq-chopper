#!/bin/bash
# Stop hook: commit all changes and push to GitHub after each Claude turn.
cd "$CLAUDE_PROJECT_DIR" || exit 0
[ -z "$(git status --porcelain)" ] && exit 0
git add -A
git commit -q -m "Auto-commit $(date '+%Y-%m-%d %H:%M:%S')" || exit 0
if git push -q origin HEAD 2>/tmp/claude-auto-push.err; then
  echo '{"systemMessage":"Auto-pushed to GitHub"}'
else
  echo "{\"systemMessage\":\"Auto-push failed: $(tr '\n"' ' ' </tmp/claude-auto-push.err)\"}"
fi
