package gitworktree

import (
	"context"
	"os"
	"path/filepath"
	"strings"
)

// git switch -c at the same tip can change HEAD without taking index.lock.
// Check the destination while Git holds its own reference transaction locks.
// Only this commit gets the extra hook. Pass through the user's hooks at
// their original paths, with the original config for any Git they launch.
func (w *ReviewedWrite) commitIndex(ctx context.Context, index, message string) error {
	output, err := gitOutput(w.checkout.TopLevel, "rev-parse", "--path-format=absolute", "--git-path", "hooks")
	if err != nil {
		return err
	}
	dir := filepath.Join(filepath.Dir(index), "hooks")
	if err := os.Mkdir(dir, 0700); err != nil {
		return err
	}
	original := strings.TrimSuffix(string(output), "\n")
	env := []string{
		"AMBIO_ORIGINAL_HOOKS=" + original,
		"AMBIO_ORIGINAL_CONFIG=" + os.Getenv("GIT_CONFIG_PARAMETERS"),
		"AMBIO_EXPECTED_REF=refs/heads/" + w.head.Branch,
		"AMBIO_EXPECTED_OID=" + w.head.Commit,
		"AMBIO_CHANGED=" + filepath.ToSlash(filepath.Join(dir, "changed")),
	}
	for _, name := range []string{"pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "post-index-change", "reference-transaction"} {
		script := "#!/bin/sh\n"
		if name == "reference-transaction" {
			script += checkCommitTarget
		} else if _, err := os.Stat(filepath.Join(original, name)); os.IsNotExist(err) {
			continue
		}
		script += forwardHook
		if err := os.WriteFile(filepath.Join(dir, name), []byte(script), 0700); err != nil {
			return err
		}
	}
	_, err = runWrite(ctx, w.dir, index, message, env, "-c", "core.hooksPath="+filepath.ToSlash(dir), "commit", "--quiet", "--file=-")
	if err != nil {
		if _, changed := os.Stat(filepath.Join(dir, "changed")); changed == nil {
			return ErrReviewChanged
		}
	}
	return err
}

// Git can also delete AUTO_MERGE in a separate transaction after the
// commit. Validate branch updates only. Replay the exact input to any
// existing reference-transaction hook, including on abort.
const checkCommitTarget = `input="$AMBIO_CHANGED.refs"
cat > "$input" || exit 1
if test "$1" = prepared; then
  while read -r old new ref; do
    case "$ref" in
      HEAD|refs/heads/*)
        if { test "$ref" != HEAD && test "$ref" != "$AMBIO_EXPECTED_REF"; } ||
           test "$(git symbolic-ref -q HEAD)" != "$AMBIO_EXPECTED_REF" ||
           test "$(git rev-parse --verify -q HEAD)" != "$AMBIO_EXPECTED_OID"; then
          : > "$AMBIO_CHANGED"
          exit 1
        fi ;;
    esac
  done < "$input"
fi
exec < "$input"
`

const forwardHook = `hook="$AMBIO_ORIGINAL_HOOKS/${0##*/}"
if test -x "$hook" && test -f "$hook"; then
  if test -n "$AMBIO_ORIGINAL_CONFIG"; then
    export GIT_CONFIG_PARAMETERS="$AMBIO_ORIGINAL_CONFIG"
  else
    unset GIT_CONFIG_PARAMETERS
  fi
  exec "$hook" "$@"
fi
`
